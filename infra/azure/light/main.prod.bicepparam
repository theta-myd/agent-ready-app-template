using './main.bicep'

param projectName = 'agentapp'
param environment = 'prod'
param location = 'japaneast'

// Replace with your pushed ACR image tag or override via CLI / GitHub Actions workflow
param containerImage = ''

// Set to "https://<container-app-fqdn>" (or your custom domain) after initial bootstrap
param appUrl = ''

// Two-step bootstrap: deploy with false first, populate Key Vault secrets out-of-band, then set to true
param enableKeyVaultSecretRefs = false

param webAppScale = {
  cpu: '0.5'
  memory: '1Gi'
  maxReplicas: 5
}

param auth = {
  accessMode: 'allowlist'
  allowedEmails: ''
  allowedDomains: ''
  // Replace with your Microsoft Entra ID App Registration values
  microsoftClientId: ''
  microsoftTenantId: ''
  // Leave empty to use az.environment().authentication.loginEndpoint (https://login.microsoftonline.com)
  microsoftAuthority: ''
  // Optional Google OAuth 2.0 client ID (leave empty to disable)
  googleClientId: ''
  enableGoogleOAuthSecretRef: false
  // Production guardrail: must remain false in prod (also enforced by main.bicep)
  enableE2ePasswordAuth: false
}

param githubOidc = {
  enabled: false
  repository: 'your-org/your-repo'
  githubEnvironment: 'prod'
}

param budget = {
  amount: 10
  // Set an email address to enable 50% / 80% / 100% monthly budget alerts
  alertEmail: ''
  startDate: ''
}
