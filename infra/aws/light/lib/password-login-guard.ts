import { Annotations, type IAspect, Stack } from 'aws-cdk-lib';
import { CfnFunction, CfnWebFunctionRevision } from 'aws-cdk-lib/aws-lambda';
import type { IConstruct } from 'constructs';
import { E2E_AUTH_ALLOWED_ENVS, type EnvName } from './config.ts';

/** Environment variable controlling E2E email/password login in apps/web. */
export const E2E_PASSWORD_AUTH_ENV = 'ENABLE_E2E_PASSWORD_AUTH';

/** Environment variable that makes apps/web serve fixture data per UI state (mock screens). */
export const MOCK_SCREENS_ENV = 'ENABLE_MOCK_SCREENS';

/** Environment variable controlling test user seeding in the DB bootstrap job. */
export const JOB_ALLOW_SEED_ENV = 'JOB_ALLOW_SEED';

const stackEnvironments = new WeakMap<Stack, EnvName>();

/** Associates a stack with its logical environment name for PasswordLoginGuard. */
export function markStackEnvironment(stack: Stack, envName: EnvName): void {
  stackEnvironments.set(stack, envName);
}

/**
 * CDK Aspect that fails synthesis if production (or unmarked) stacks enable E2E password auth,
 * mock screens, or test-user seeding.
 *
 * Enforced invariants:
 * - On `CfnWebFunctionRevision` in non-dev (or unmarked) stacks:
 *   `ENABLE_E2E_PASSWORD_AUTH` MUST be explicitly `"false"` and `APP_STAGE` must match the stack environment.
 * - On `CfnFunction` in non-dev (or unmarked) stacks:
 *   `ENABLE_E2E_PASSWORD_AUTH` (if present) MUST be `"false"`, and `JOB_ALLOW_SEED` (if present) MUST be `"false"`.
 * - On both: `ENABLE_MOCK_SCREENS` (if present and not `"false"`) is allowed only in dev stacks with a
 *   matching `APP_STAGE`. The stacks do not set it; the app also refuses to start with it in production.
 */
export class PasswordLoginGuard implements IAspect {
  visit(node: IConstruct): void {
    if (!(node instanceof CfnWebFunctionRevision) && !(node instanceof CfnFunction)) {
      return;
    }

    const stack = Stack.of(node);
    const envName = stackEnvironments.get(stack);
    const isE2eAllowed = envName !== undefined && E2E_AUTH_ALLOWED_ENVS.includes(envName);

    if (node instanceof CfnWebFunctionRevision) {
      const serviceConfig = stack.resolve(node.serviceConfig) as
        | { environmentVariables?: Record<string, unknown> }
        | undefined;
      const vars = serviceConfig?.environmentVariables ?? {};
      checkMockScreens(node, `Web function revision ${node.node.path}`, vars, envName, isE2eAllowed);
      const flagValue = vars[E2E_PASSWORD_AUTH_ENV];

      if (!isE2eAllowed && flagValue !== 'false') {
        Annotations.of(node).addError(
          `Web function revision ${node.node.path}: ${E2E_PASSWORD_AUTH_ENV} must be "false" in '${String(envName)}' ` +
            `(got ${JSON.stringify(flagValue)}). E2E password authentication is strictly blocked in production.`,
        );
      }

      if (flagValue === 'true' && vars.APP_STAGE !== envName) {
        Annotations.of(node).addError(
          `Web function revision ${node.node.path}: ${E2E_PASSWORD_AUTH_ENV}="true" requires APP_STAGE to match stack environment '${String(envName)}' ` +
            `(got APP_STAGE=${JSON.stringify(vars.APP_STAGE)}).`,
        );
      }
      return;
    }

    if (node instanceof CfnFunction) {
      const environment = stack.resolve(node.environment) as { variables?: Record<string, unknown> } | undefined;
      const vars = environment?.variables ?? {};
      checkMockScreens(node, `Lambda function ${node.node.path}`, vars, envName, isE2eAllowed);

      if (E2E_PASSWORD_AUTH_ENV in vars && vars[E2E_PASSWORD_AUTH_ENV] !== 'false' && !isE2eAllowed) {
        Annotations.of(node).addError(
          `Lambda function ${node.node.path}: ${E2E_PASSWORD_AUTH_ENV} must be "false" in '${String(envName)}' ` +
            `(got ${JSON.stringify(vars[E2E_PASSWORD_AUTH_ENV])}).`,
        );
      }

      if (JOB_ALLOW_SEED_ENV in vars && vars[JOB_ALLOW_SEED_ENV] !== 'false' && !isE2eAllowed) {
        Annotations.of(node).addError(
          `Lambda function ${node.node.path}: ${JOB_ALLOW_SEED_ENV} must be "false" in '${String(envName)}' ` +
            `(got ${JSON.stringify(vars[JOB_ALLOW_SEED_ENV])}).`,
        );
      }
    }
  }
}

function checkMockScreens(
  node: IConstruct,
  where: string,
  vars: Record<string, unknown>,
  envName: EnvName | undefined,
  isAllowedEnv: boolean,
): void {
  if (!(MOCK_SCREENS_ENV in vars) || vars[MOCK_SCREENS_ENV] === 'false') return;
  if (!isAllowedEnv || vars.APP_STAGE !== envName) {
    Annotations.of(node).addError(
      `${where}: ${MOCK_SCREENS_ENV}=${JSON.stringify(vars[MOCK_SCREENS_ENV])} is permitted only in ` +
        `${E2E_AUTH_ALLOWED_ENVS.join(', ')} with matching APP_STAGE ` +
        `(stack env '${String(envName)}', APP_STAGE ${JSON.stringify(vars.APP_STAGE)}). Mock screens are blocked in production.`,
    );
  }
}
