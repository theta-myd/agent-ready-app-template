// Infrastructure-level guardrails for non-production E2E password authentication.
//
// apps/web uses ENABLE_E2E_PASSWORD_AUTH=true exclusively for local/dev E2E runs.
// Production environments must ALWAYS keep ENABLE_E2E_PASSWORD_AUTH="false".
// Enforcement happens at two layers:
//   1. Config resolution (resolveEnableE2ePasswordAuth) fails immediately before synth.
//   2. PasswordLoginGuard CDK Aspect inspects every synthesized ECS container definition
//      and fails synth if ENABLE_E2E_PASSWORD_AUTH is not "false" outside allowed envs.

/** Environment variable controlling E2E email/password login in apps/web. */
export const E2E_PASSWORD_AUTH_FLAG = 'ENABLE_E2E_PASSWORD_AUTH';

/**
 * Environment variable that makes apps/web serve fixture data per UI state (mock screens). The stacks do
 * not set it; PasswordLoginGuard applies the same rule as ENABLE_E2E_PASSWORD_AUTH, and the app also
 * refuses to start with it in production.
 */
export const MOCK_SCREENS_FLAG = 'ENABLE_MOCK_SCREENS';

/** Environments permitted to opt into ENABLE_E2E_PASSWORD_AUTH=true (and ENABLE_MOCK_SCREENS=true). */
export const E2E_PASSWORD_AUTH_ALLOWED_ENVS: readonly string[] = ['dev'];

/**
 * Resolve the effective enableE2ePasswordAuth boolean from preset defaults and optional CDK context.
 * Strictly rejects `true` for any environment outside E2E_PASSWORD_AUTH_ALLOWED_ENVS (e.g. prod).
 */
export function resolveEnableE2ePasswordAuth(
  envName: string,
  base: boolean,
  contextValue: unknown,
  key = 'enableE2ePasswordAuth',
): boolean {
  let value = base;
  if (contextValue !== undefined) {
    if (contextValue === true || contextValue === 'true') {
      value = true;
    } else if (contextValue === false || contextValue === 'false') {
      value = false;
    } else {
      throw new Error(`${key} must be true or false (got ${String(contextValue)})`);
    }
  }
  if (value && !E2E_PASSWORD_AUTH_ALLOWED_ENVS.includes(envName)) {
    throw new Error(
      `${key}: ${E2E_PASSWORD_AUTH_FLAG}=true is permitted only in ${E2E_PASSWORD_AUTH_ALLOWED_ENVS.join(', ')} ` +
        `(forbidden in env "${envName}")`,
    );
  }
  return value;
}

/**
 * Environment variables attached to the apps/web container expressing deployment stage
 * and the E2E password-auth toggle.
 */
export function appAuthStageEnvironment(envName: string, enableE2ePasswordAuth: boolean): Record<string, string> {
  return {
    APP_STAGE: envName,
    [E2E_PASSWORD_AUTH_FLAG]: enableE2ePasswordAuth ? 'true' : 'false',
  };
}
