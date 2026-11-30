using './main.bicep'

param projectName = 'agentapp'
param environment = 'dev'
param location = 'japaneast'

// Leave empty on initial bootstrap; set to "<acr>.azurecr.io/web:<tag>" after pushing apps/web (linux/amd64)
param containerImage = ''

// Set to "https://<container-app-fqdn>" (or your custom domain) after the first deployment creates the FQDN
param appUrl = ''

// Two-step bootstrap: deploy with false first, populate Key Vault secrets out-of-band, then set to true
param enableKeyVaultSecretRefs = false

param webAppScale = {
  cpu: '0.5'
  memory: '1Gi'
  maxReplicas: 2
}

param auth = {
  accessMode: 'allowlist'
  allowedEmails: ''
  allowedDomains: ''
  // Replace with your Microsoft Entra ID App Registration values (leave empty to disable)
  microsoftClientId: ''
  microsoftTenantId: ''
  // Leave empty to use az.environment().authentication.loginEndpoint (https://login.microsoftonline.com)
  microsoftAuthority: ''
  // Optional Google OAuth 2.0 client ID (leave empty to disable)
  googleClientId: ''
  enableGoogleOAuthSecretRef: false
  enableE2ePasswordAuth: false
}

param githubOidc = {
  enabled: false
  repository: 'your-org/your-repo'
  githubEnvironment: 'dev'
}

param budget = {
  amount: 10
  // Set an email address to enable 50% / 80% / 100% monthly budget alerts
  alertEmail: ''
  startDate: ''
}
