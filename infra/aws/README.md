# infra/aws

AWS CDK (TypeScript executed with `bun`) Infrastructure as Code for Amazon Web Services (`ap-northeast-1` + `us-east-1` edge), organized into independent standalone CDK projects by architecture variant:

| Variant | Directory | Primary Stack | Monthly Cost Target | Status |
|---|---|---|---|---|
| **Light** (default) | [`./light/`](./light/README.md) | CloudFront + OAC (`always-amz-auth`) + Lambda Web Functions (`nodejs24.x` ARM64) + Amazon Aurora DSQL (IAM auth, zero VPC) + Amazon Cognito Managed Login (MFA + Passkey) + Secrets Manager + SSM + AWS Budgets + GitHub OIDC | `<$10/month` (scale-to-zero, idle `~$0.80–$1.40/month` with default `wafMode = "none"`) | Implemented ([ADR-0003](../../docs/adr/0003-aws-light-architecture.md)) |
| **Standard** | `./standard/` *(upcoming)* | CloudFront + VPC Origins + Internal ALB + Amazon ECS Fargate (`app` + `api` Rust Connect RPC) + Aurora PostgreSQL Serverless v2 (RLS) + Amazon Cognito Managed Login + GitHub OIDC | Multi-AZ production baseline ([ADR-0004](../../docs/adr/0004-aws-standard-architecture.md)) | Tracked in [#54](https://github.com/theta-mynd/agent-ready-app-template/issues/54) / [#85](https://github.com/theta-mynd/agent-ready-app-template/issues/85) |

## Quick Links

- **Light CDK setup, context options & two-phase deploy:** [light/README.md](./light/README.md)
- **CI validation:** [`.github/workflows/aws-cdk-ci.yml`](../../.github/workflows/aws-cdk-ci.yml) runs `bun run check`, `bun run lint`, `bun run test`, offline `cdk synth`, and `cdk-nag` verification on `light/` (and automatically validates `standard/` once present).
- **Keyless Light deployment:** [`.github/workflows/deploy-aws-light.yml`](../../.github/workflows/deploy-aws-light.yml) runs manual `workflow_dispatch` deployments via AWS IAM OIDC.
