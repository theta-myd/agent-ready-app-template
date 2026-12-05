import { Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import { type IVpc, SecurityGroup, SubnetType } from 'aws-cdk-lib/aws-ec2';
import { Repository, TagMutability } from 'aws-cdk-lib/aws-ecr';
import { LogGroup } from 'aws-cdk-lib/aws-logs';
import {
  AuroraPostgresEngineVersion,
  ClusterInstance,
  Credentials,
  DatabaseCluster,
  DatabaseClusterEngine,
} from 'aws-cdk-lib/aws-rds';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import type { Construct } from 'constructs';
import type { EnvConfig } from './config.ts';
import { acknowledge } from './nag.ts';

export interface DataStackProps extends StackProps {
  readonly config: EnvConfig;
  readonly vpc: IVpc;
}

/** PostgreSQL database and least-privilege role names aligned with the Standard multi-tenant RLS schema and `docker/postgres/initdb.d/01-init.sql`. */
export const DB = {
  database: 'app',
  masterUsername: 'dbadmin',
  migrator: 'migrator',
  authUser: 'auth_user',
  appUser: 'app_user',
} as const;

/**
 * Stateful data tier separated from ECS compute so service redeploys never disrupt data or images:
 * - Amazon Aurora PostgreSQL 18 Serverless v2 (`PRIVATE_ISOLATED`, `rds.force_ssl = 1`, encrypted, IAM auth enabled)
 * - AWS Secrets Manager role secrets (`db/master`, `db/migrator`, `db/auth_user`, `db/app_user`)
 * - Amazon ECR repositories (`app`, `api`) with immutable SHA tags, scan-on-push, and 30-image lifecycle retention
 */
export class DataStack extends Stack {
  readonly cluster: DatabaseCluster;
  readonly dbSecurityGroup: SecurityGroup;
  readonly masterSecret: Secret;
  readonly migratorSecret: Secret;
  readonly authUserSecret: Secret;
  readonly appUserSecret: Secret;
  readonly appRepository: Repository;
  readonly apiRepository: Repository;

  constructor(scope: Construct, id: string, props: DataStackProps) {
    super(scope, id, props);
    const { config, vpc } = props;

    // Port 5432 ingress is added by ServiceStack exclusively from app, api, and one-off job Security Groups.
    this.dbSecurityGroup = new SecurityGroup(this, 'DbSecurityGroup', {
      vpc,
      description: 'Aurora PostgreSQL 18 Serverless v2',
      allowAllOutbound: false,
    });

    const clusterIdentifier = `${config.prefix}-db`;
    const dbLogGroup = new LogGroup(this, 'DbLogGroup', {
      logGroupName: `/aws/rds/cluster/${clusterIdentifier}/postgresql`,
      retention: config.logRetention,
      removalPolicy: config.removalPolicy,
    });

    this.masterSecret = this.roleSecret(
      config,
      'MasterSecret',
      'master',
      DB.masterUsername,
      'Aurora master credentials (db-bootstrap task only)',
    );
    this.migratorSecret = this.roleSecret(
      config,
      'MigratorSecret',
      DB.migrator,
      DB.migrator,
      'PostgreSQL schema owner / sqlx migrator role',
    );
    this.authUserSecret = this.roleSecret(
      config,
      'AuthUserSecret',
      DB.authUser,
      DB.authUser,
      'Better Auth BFF runtime role (auth schema only, NOBYPASSRLS)',
    );
    this.appUserSecret = this.roleSecret(
      config,
      'AppUserSecret',
      DB.appUser,
      DB.appUser,
      'Rust API runtime role (app schema only, NOBYPASSRLS / FORCE RLS)',
    );

    this.cluster = new DatabaseCluster(this, 'Cluster', {
      clusterIdentifier,
      defaultDatabaseName: DB.database,
      engine: DatabaseClusterEngine.auroraPostgres({ version: AuroraPostgresEngineVersion.VER_18_4 }),
      credentials: Credentials.fromSecret(this.masterSecret),
      writer: ClusterInstance.serverlessV2('writer'),
      readers: Array.from({ length: config.aurora.readers }, (_, i) =>
        ClusterInstance.serverlessV2(`reader${i + 1}`, { scaleWithWriter: true }),
      ),
      serverlessV2MinCapacity: config.aurora.minAcu,
      serverlessV2MaxCapacity: config.aurora.maxAcu,
      vpc,
      vpcSubnets: { subnetType: SubnetType.PRIVATE_ISOLATED },
      securityGroups: [this.dbSecurityGroup],
      storageEncrypted: true,
      iamAuthentication: true,
      // Reject unencrypted client connections at the server in addition to client-side sslmode=verify-full.
      parameters: { 'rds.force_ssl': '1' },
      deletionProtection: config.aurora.deletionProtection,
      backup: { retention: Duration.days(config.aurora.backupRetentionDays) },
      cloudwatchLogsExports: ['postgresql'],
      removalPolicy: config.removalPolicy === RemovalPolicy.DESTROY ? RemovalPolicy.DESTROY : RemovalPolicy.SNAPSHOT,
    });
    this.cluster.node.addDependency(dbLogGroup);

    if (!config.aurora.deletionProtection) {
      acknowledge(this.cluster, {
        id: 'AwsSolutions-RDS10',
        reason: 'dev disables Aurora deletion protection for disposable environments (enabled in prod).',
      });
    }

    const createRepo = (logicalId: string, name: string) =>
      new Repository(this, logicalId, {
        repositoryName: `${config.prefix}-${name}`,
        imageScanOnPush: true,
        imageTagMutability: TagMutability.IMMUTABLE,
        lifecycleRules: [{ description: 'Keep the latest 30 images', maxImageCount: 30 }],
        removalPolicy: config.removalPolicy,
      });

    this.appRepository = createRepo('AppRepository', 'app');
    this.apiRepository = createRepo('ApiRepository', 'api');
  }

  private roleSecret(
    config: EnvConfig,
    logicalId: string,
    secretKey: string,
    username: string,
    description: string,
  ): Secret {
    const secret = new Secret(this, logicalId, {
      secretName: `${config.prefix}/db/${secretKey}`,
      description,
      generateSecretString: {
        secretStringTemplate: JSON.stringify({ username }),
        generateStringKey: 'password',
        excludePunctuation: true,
        passwordLength: 32,
      },
      removalPolicy: config.removalPolicy,
    });
    acknowledge(secret, {
      id: 'AwsSolutions-SMG4',
      reason: 'DB role passwords are synced by db-bootstrap; automatic rotation requires a custom rotation Lambda.',
    });
    return secret;
  }
}
