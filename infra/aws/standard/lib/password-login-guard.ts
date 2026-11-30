import { Annotations, type IAspect, Stack } from 'aws-cdk-lib';
import { CfnTaskDefinition } from 'aws-cdk-lib/aws-ecs';
import type { IConstruct } from 'constructs';
import { E2E_PASSWORD_AUTH_ALLOWED_ENVS, E2E_PASSWORD_AUTH_FLAG, MOCK_SCREENS_FLAG } from './password-login.ts';

/** Flags that must stay off outside E2E_PASSWORD_AUTH_ALLOWED_ENVS. */
const NON_PRODUCTION_FLAGS = [E2E_PASSWORD_AUTH_FLAG, MOCK_SCREENS_FLAG] as const;

/** Tracks each synthesized stack's canonical environment name (`dev` | `prod`). */
const stackEnvironments = new WeakMap<Stack, string>();

/** Register a stack's environment name with PasswordLoginGuard. */
export function markStackEnvironment(stack: Stack, envName: string): void {
  stackEnvironments.set(stack, envName);
}

/**
 * CDK Aspect that verifies no ECS task definition enables E2E password auth or mock screens
 * (`ENABLE_E2E_PASSWORD_AUTH` / `ENABLE_MOCK_SCREENS` != `"false"`, or injected via Secrets Manager
 * where the value cannot be proven `"false"`) in production or unregistered stacks.
 */
export class PasswordLoginGuard implements IAspect {
  visit(node: IConstruct): void {
    if (!(node instanceof CfnTaskDefinition)) return;
    const stack = Stack.of(node);
    const envName = stackEnvironments.get(stack);
    const allowed = envName !== undefined && E2E_PASSWORD_AUTH_ALLOWED_ENVS.includes(envName);

    const containers = stack.resolve(node.containerDefinitions) as
      | { name?: string; environment?: { name: string; value: unknown }[]; secrets?: { name: string }[] }[]
      | undefined;

    for (const container of containers ?? []) {
      const env = Object.fromEntries((container.environment ?? []).map((entry) => [entry.name, entry.value]));
      const secretNames = (container.secrets ?? []).map((secret) => secret.name);
      const where = `task definition ${node.node.path} container "${container.name ?? 'unknown'}"`;

      for (const flag of NON_PRODUCTION_FLAGS) {
        if (secretNames.includes(flag) && !allowed) {
          Annotations.of(node).addError(
            `${where}: ${flag} must not be injected via secrets in stack env "${String(envName)}"`,
          );
          continue;
        }

        if (flag in env) {
          const value = env[flag];
          if (value === 'false') continue;
          const stage = env.APP_STAGE;
          if (!allowed || stage !== envName) {
            Annotations.of(node).addError(
              `${where}: ${flag}=${JSON.stringify(value)} is permitted only in ` +
                `${E2E_PASSWORD_AUTH_ALLOWED_ENVS.join(', ')} with matching APP_STAGE ` +
                `(stack env "${String(envName)}", APP_STAGE "${String(stage)}")`,
            );
          }
        }
      }
    }
  }
}
