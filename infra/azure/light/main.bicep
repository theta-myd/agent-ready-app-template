targetScope = 'resourceGroup'

@description('Target deployment environment.')
type EnvironmentType = 'dev' | 'prod'

@description('Access control mode for Better Auth.')
type AuthAccessModeType = 'allowlist' | 'open'

@description('Container App compute and scaling configuration (minReplicas is fixed at 0 for Light scale-to-zero).')
type WebAppScaleConfigType = {
  @description('CPU cores allocated per apps/web replica (e.g. "0.5").')
  cpu: string
  @description('Memory allocated per apps/web replica (e.g. "1Gi").')
  memory: string
  @description('Maximum replicas on the Consumption profile.')
  @minValue(1)
  @maxValue(30)
  maxReplicas: int
}

@description('Non-secret authentication and OAuth provider configuration for Better Auth.')
type AuthConfigType = {
  @description('Access control mode ("allowlist" recommended by default, or "open").')
  accessMode: AuthAccessModeType
  @description('Comma-separated allowlisted user emails when accessMode is "allowlist".')
  allowedEmails: string
  @description('Comma-separated allowlisted email domains when accessMode is "allowlist".')
  allowedDomains: string
  @description('Microsoft Entra ID application (client) ID. Leave empty to disable Microsoft Entra ID login.')
  microsoftClientId: string
  @description('Microsoft Entra ID tenant ID (or "common" / "organizations"). Leave empty to disable Microsoft Entra ID login.')
  microsoftTenantId: string
  @description('Microsoft Entra ID authority base URL (defaults to https://login.microsoftonline.com when empty).')
  microsoftAuthority: string
  @description('Google OAuth 2.0 client ID. Leave empty to disable Google login.')
  googleClientId: string
  @description('Mount google-client-secret from Key Vault when enableKeyVaultSecretRefs is true and googleClientId is set.')
  enableGoogleOAuthSecretRef: bool
  @description('Enable password-based E2E test auth (always forced to false when environment == "prod").')
  enableE2ePasswordAuth: bool
}

@description('Optional GitHub Actions OIDC Federated Identity Credential configuration.')
type GitHubOidcConfigType = {
  @description('Provision the id-deploy User-Assigned Managed Identity and GitHub Actions OIDC federated credential.')
  enabled: bool
  @description('GitHub repository in "<owner>/<repo>" format (required when enabled is true).')
  repository: string
  @description('GitHub Actions environment name for the OIDC subject claim. Defaults to the deployment environment when empty.')
  githubEnvironment: string
}

@description('Optional Azure Consumption Budget configuration for early spend alerts.')
type BudgetConfigType = {
  @description('Monthly budget amount in billing currency (default: 10 USD for Light architecture).')
  @minValue(1)
  amount: int
  @description('Alert notification email address. Leave empty to skip creating the Consumption Budget resource.')
  alertEmail: string
  @description('Optional explicit budget start date (YYYY-MM-01T00:00:00Z). Leave empty to default to the current month.')
  startDate: string
}

@description('Short lowercase project prefix used in resource names.')
@minLength(2)
@maxLength(16)
param projectName string = 'agentapp'

@description('Deployment environment ("dev" or "prod").')
param environment EnvironmentType = 'dev'

@description('Azure region for all Light resources (recommended: japaneast).')
param location string = resourceGroup().location

@description('Full container image reference for apps/web (linux/amd64, e.g. "<acr>.azurecr.io/web:<sha>"). Leave empty on initial bootstrap to deploy the public placeholder image.')
param containerImage string = ''

@description('Public application URL for PUBLIC_APP_URL and BETTER_AUTH_URL. Leave empty on initial bootstrap before the Container App FQDN is created.')
param appUrl string = ''

@description('Two-step Key Vault secret bootstrap flag. Keep false on initial deploy until Key Vault secrets are populated out-of-band, then set to true.')
param enableKeyVaultSecretRefs bool = false

@description('Container App compute and scaling settings.')
param webAppScale WebAppScaleConfigType = {
  cpu: '0.5'
  memory: '1Gi'
  maxReplicas: 2
}

@description('Non-secret Better Auth and OAuth provider settings.')
param auth AuthConfigType = {
  accessMode: 'allowlist'
  allowedEmails: ''
  allowedDomains: ''
  microsoftClientId: ''
  microsoftTenantId: ''
  microsoftAuthority: ''
  googleClientId: ''
  enableGoogleOAuthSecretRef: false
  enableE2ePasswordAuth: false
}

@description('Optional GitHub Actions OIDC deployment identity settings.')
param githubOidc GitHubOidcConfigType = {
  enabled: false
  repository: ''
  githubEnvironment: ''
}

@description('Optional Azure Consumption Budget settings (50% / 80% / 100% alerts).')
param budget BudgetConfigType = {
  amount: 10
  alertEmail: ''
  startDate: ''
}

@description('Default budget start date anchored to the first day of the current UTC month.')
param defaultBudgetStartDate string = '${utcNow('yyyy')}-${utcNow('MM')}-01T00:00:00Z'

@description('Enable AVM deployment telemetry.')
param enableTelemetry bool = true

var compactPrefix = replace(toLower(projectName), '-', '')
var uniqueSuffix = take(uniqueString(resourceGroup().id, projectName, environment), 6)

var logAnalyticsName = 'log-${projectName}-${environment}-${uniqueSuffix}'
var webIdentityName = 'id-${projectName}-web-${environment}-${uniqueSuffix}'
var deployIdentityName = 'id-${projectName}-deploy-${environment}-${uniqueSuffix}'
var acrName = take('acr${compactPrefix}${environment}${uniqueSuffix}', 50)
var keyVaultName = 'kv-${take(compactPrefix, 8)}-${environment}-${uniqueSuffix}'
var cosmosAccountName = take('cosmos-${compactPrefix}-${environment}-${uniqueSuffix}', 44)
var containerAppsEnvName = 'cae-${projectName}-${environment}-${uniqueSuffix}'
var containerAppName = 'ca-${take(compactPrefix, 12)}-web-${environment}-${uniqueSuffix}'
var budgetName = 'budget-${projectName}-${environment}'

var cosmosDatabaseName = 'app'
var cosmosContainerName = 'todos'
// Built-in Azure Cosmos DB for NoSQL data-plane role: Cosmos DB Built-in Data Contributor
var cosmosDataContributorRoleId = '00000000-0000-0000-0000-000000000002'

// Production auth guardrail: always disable password-based E2E auth in prod
var effectiveEnableE2ePasswordAuth = environment == 'prod' ? false : auth.enableE2ePasswordAuth

var useAppImage = !empty(containerImage)
var placeholderContainerImage = 'mcr.microsoft.com/azuredocs/containerapps-helloworld:latest'
var defaultLoginEndpoint = az.environment().authentication.loginEndpoint
var normalizedDefaultAuthority = endsWith(defaultLoginEndpoint, '/')
  ? substring(defaultLoginEndpoint, 0, max(length(defaultLoginEndpoint) - 1, 0))
  : defaultLoginEndpoint
var effectiveMicrosoftAuthority = !empty(auth.microsoftAuthority) ? auth.microsoftAuthority : normalizedDefaultAuthority
var effectiveGithubEnvironment = !empty(githubOidc.githubEnvironment) ? githubOidc.githubEnvironment : environment

var commonTags = {
  project: projectName
  environment: environment
  architecture: 'azure-light'
  managedBy: 'bicep'
}

module logAnalytics 'br/public:avm/res/operational-insights/workspace:0.16.2' = {
  params: {
    name: logAnalyticsName
    location: location
    skuName: 'PerGB2018'
    dataRetention: 30
    // Standalone PerGB2018 workspaces do not use Dedicated Cluster CMK
    forceCmkForQuery: false
    publicNetworkAccessForIngestion: 'Enabled'
    publicNetworkAccessForQuery: 'Enabled'
    tags: commonTags
    enableTelemetry: enableTelemetry
  }
}

module idWeb 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  params: {
    name: webIdentityName
    location: location
    tags: commonTags
    enableTelemetry: enableTelemetry
  }
}

module idDeploy 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = if (githubOidc.enabled && !empty(githubOidc.repository)) {
  params: {
    name: deployIdentityName
    location: location
    federatedIdentityCredentials: [
      {
        name: 'github-actions-${effectiveGithubEnvironment}'
        issuer: 'https://token.actions.githubusercontent.com'
        subject: 'repo:${githubOidc.repository}:environment:${effectiveGithubEnvironment}'
        audiences: [
          'api://AzureADTokenExchange'
        ]
      }
    ]
    tags: commonTags
    enableTelemetry: enableTelemetry
  }
}

var acrDeployRoleAssignments = githubOidc.enabled && !empty(githubOidc.repository)
  ? [
      {
        principalId: idDeploy.?outputs.principalId ?? ''
        roleDefinitionIdOrName: 'AcrPush'
        principalType: 'ServicePrincipal'
        description: 'Allow GitHub Actions OIDC deploy identity to push apps/web container images'
      }
    ]
  : []

module containerRegistry 'br/public:avm/res/container-registry/registry:0.13.3' = {
  params: {
    name: acrName
    location: location
    acrSku: 'Basic'
    acrAdminUserEnabled: false
    anonymousPullEnabled: false
    publicNetworkAccess: 'Enabled'
    // Basic SKU does not support networkRuleSet; keep defaultAction Allow so AVM omits networkRuleSet
    networkRuleSetDefaultAction: 'Allow'
    zoneRedundancy: 'Disabled'
    roleAssignments: concat(
      [
        {
          principalId: idWeb.outputs.principalId
          roleDefinitionIdOrName: 'AcrPull'
          principalType: 'ServicePrincipal'
          description: 'Allow apps/web runtime identity to pull container images without registry credentials'
        }
      ],
      acrDeployRoleAssignments
    )
    tags: commonTags
    enableTelemetry: enableTelemetry
  }
}

module keyVault 'br/public:avm/res/key-vault/vault:0.15.0' = {
  params: {
    name: keyVaultName
    location: location
    sku: 'standard'
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 90
    enablePurgeProtection: true
    publicNetworkAccess: 'Enabled'
    enableVaultForDeployment: false
    enableVaultForDiskEncryption: false
    enableVaultForTemplateDeployment: false
    roleAssignments: [
      {
        principalId: idWeb.outputs.principalId
        roleDefinitionIdOrName: 'Key Vault Secrets User'
        principalType: 'ServicePrincipal'
        description: 'Allow apps/web runtime identity to resolve Container Apps Key Vault secret references'
      }
    ]
    tags: commonTags
    enableTelemetry: enableTelemetry
  }
}

module cosmosDb 'br/public:avm/res/document-db/database-account:0.21.2' = {
  params: {
    name: cosmosAccountName
    location: location
    capacityMode: 'Serverless'
    disableLocalAuthentication: true
    disableKeyBasedMetadataWriteAccess: true
    zoneRedundant: false
    enableAutomaticFailover: false
    backupPolicyType: 'Continuous'
    backupPolicyContinuousTier: 'Continuous7Days'
    networkRestrictions: {
      publicNetworkAccess: 'Enabled'
    }
    sqlDatabases: [
      {
        name: cosmosDatabaseName
        containers: [
          {
            name: cosmosContainerName
            paths: [
              '/userId'
            ]
            kind: 'Hash'
            version: 2
          }
        ]
      }
    ]
    sqlRoleAssignments: [
      {
        principalId: idWeb.outputs.principalId
        roleDefinitionId: cosmosDataContributorRoleId
      }
    ]
    tags: commonTags
    enableTelemetry: enableTelemetry
  }
}

module containerAppsEnvironment 'br/public:avm/res/app/managed-environment:0.17.1' = {
  params: {
    name: containerAppsEnvName
    location: location
    // Consumption-only Workload Profiles v2 on Azure Managed Network (no VNet, no Private Endpoint, $0 idle)
    workloadProfiles: [
      {
        name: 'Consumption'
        workloadProfileType: 'Consumption'
      }
    ]
    internal: false
    publicNetworkAccess: 'Enabled'
    zoneRedundant: false
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsWorkspaceResourceId: logAnalytics.outputs.resourceId
    }
    tags: commonTags
    enableTelemetry: enableTelemetry
  }
}

var keyVaultBaseUri = endsWith(keyVault.outputs.uri, '/') ? keyVault.outputs.uri : '${keyVault.outputs.uri}/'

var webSecrets = enableKeyVaultSecretRefs
  ? concat(
      [
        {
          name: 'better-auth-secret'
          keyVaultUrl: '${keyVaultBaseUri}secrets/better-auth-secret'
          identity: idWeb.outputs.resourceId
        }
      ],
      !empty(auth.microsoftClientId)
        ? [
            {
              name: 'microsoft-client-secret'
              keyVaultUrl: '${keyVaultBaseUri}secrets/microsoft-client-secret'
              identity: idWeb.outputs.resourceId
            }
          ]
        : [],
      auth.enableGoogleOAuthSecretRef && !empty(auth.googleClientId)
        ? [
            {
              name: 'google-client-secret'
              keyVaultUrl: '${keyVaultBaseUri}secrets/google-client-secret'
              identity: idWeb.outputs.resourceId
            }
          ]
        : []
    )
  : []

var baseEnvVars = [
  {
    name: 'NODE_ENV'
    value: 'production'
  }
  {
    name: 'PORT'
    value: '8080'
  }
  {
    name: 'ARCHITECTURE_VARIANT'
    value: 'light'
  }
  {
    name: 'AZURE_COSMOS_ENDPOINT'
    value: cosmosDb.outputs.endpoint
  }
  {
    name: 'AZURE_COSMOS_DATABASE'
    value: cosmosDatabaseName
  }
  {
    name: 'AZURE_COSMOS_CONTAINER'
    value: cosmosContainerName
  }
  {
    name: 'AZURE_CLIENT_ID'
    value: idWeb.outputs.clientId
  }
  {
    name: 'AUTH_ACCESS_MODE'
    value: auth.accessMode
  }
  {
    name: 'ALLOWED_EMAILS'
    value: auth.allowedEmails
  }
  {
    name: 'ALLOWED_DOMAINS'
    value: auth.allowedDomains
  }
  {
    name: 'ENABLE_E2E_PASSWORD_AUTH'
    value: string(effectiveEnableE2ePasswordAuth)
  }
  {
    // Mock screens serve fixture data instead of real data. Development only: apps/web refuses to
    // start with it on unless APP_STAGE is local, dev, or test.
    name: 'ENABLE_MOCK_SCREENS'
    value: 'false'
  }
]

var appUrlEnvVars = !empty(appUrl)
  ? [
      {
        name: 'PUBLIC_APP_URL'
        value: appUrl
      }
      {
        name: 'BETTER_AUTH_URL'
        value: appUrl
      }
    ]
  : []

var microsoftAuthEnvVars = !empty(auth.microsoftClientId)
  ? [
      {
        name: 'MICROSOFT_CLIENT_ID'
        value: auth.microsoftClientId
      }
      {
        name: 'MICROSOFT_TENANT_ID'
        value: auth.microsoftTenantId
      }
      {
        name: 'MICROSOFT_AUTHORITY'
        value: effectiveMicrosoftAuthority
      }
    ]
  : []

var googleAuthEnvVars = !empty(auth.googleClientId)
  ? [
      {
        name: 'GOOGLE_CLIENT_ID'
        value: auth.googleClientId
      }
    ]
  : []

var secretRefEnvVars = enableKeyVaultSecretRefs
  ? concat(
      [
        {
          name: 'BETTER_AUTH_SECRET'
          secretRef: 'better-auth-secret'
        }
      ],
      !empty(auth.microsoftClientId)
        ? [
            {
              name: 'MICROSOFT_CLIENT_SECRET'
              secretRef: 'microsoft-client-secret'
            }
          ]
        : [],
      auth.enableGoogleOAuthSecretRef && !empty(auth.googleClientId)
        ? [
            {
              name: 'GOOGLE_CLIENT_SECRET'
              secretRef: 'google-client-secret'
            }
          ]
        : []
    )
  : []

var webContainerProbes = useAppImage
  ? [
      {
        type: 'Readiness'
        httpGet: {
          path: '/api/health'
          port: 8080
          scheme: 'HTTP'
        }
        initialDelaySeconds: 3
        periodSeconds: 10
        timeoutSeconds: 3
        failureThreshold: 3
      }
      {
        type: 'Liveness'
        httpGet: {
          path: '/api/health'
          port: 8080
          scheme: 'HTTP'
        }
        initialDelaySeconds: 10
        periodSeconds: 30
        timeoutSeconds: 3
        failureThreshold: 3
      }
    ]
  : []

module webContainerApp 'br/public:avm/res/app/container-app:0.23.1' = {
  params: {
    name: containerAppName
    location: location
    environmentResourceId: containerAppsEnvironment.outputs.resourceId
    workloadProfileName: 'Consumption'
    managedIdentities: {
      systemAssigned: false
      userAssignedResourceIds: [
        idWeb.outputs.resourceId
      ]
    }
    registries: [
      {
        server: containerRegistry.outputs.loginServer
        identity: idWeb.outputs.resourceId
      }
    ]
    ingressExternal: true
    ingressAllowInsecure: false
    ingressTargetPort: useAppImage ? 8080 : 80
    ingressTransport: 'auto'
    scaleSettings: {
      minReplicas: 0
      maxReplicas: webAppScale.maxReplicas
    }
    secrets: webSecrets
    containers: [
      {
        name: 'web'
        image: useAppImage ? containerImage : placeholderContainerImage
        resources: {
          cpu: json(webAppScale.cpu)
          memory: webAppScale.memory
        }
        env: concat(baseEnvVars, appUrlEnvVars, microsoftAuthEnvVars, googleAuthEnvVars, secretRefEnvVars)
        probes: webContainerProbes
      }
    ]
    tags: commonTags
    enableTelemetry: enableTelemetry
  }
}

module monthlyBudget 'br/public:avm/res/consumption/budget/rg-scope:0.1.0' = if (!empty(budget.alertEmail)) {
  params: {
    name: budgetName
    amount: budget.amount
    resetPeriod: 'Monthly'
    startDate: !empty(budget.startDate) ? budget.startDate : defaultBudgetStartDate
    thresholds: [
      50
      80
      100
    ]
    contactEmails: [
      budget.alertEmail
    ]
    enableTelemetry: enableTelemetry
  }
}

@description('Public HTTPS URL of the deployed Azure Container App.')
output appUrl string = 'https://${webContainerApp.outputs.fqdn}'

@description('Azure Container App resource name.')
output containerAppName string = webContainerApp.outputs.name

@description('Azure Container Registry resource name.')
output containerRegistryName string = containerRegistry.outputs.name

@description('Azure Container Registry login server (e.g. acrxxxx.azurecr.io).')
output containerRegistryLoginServer string = containerRegistry.outputs.loginServer

@description('Azure Key Vault resource name.')
output keyVaultName string = keyVault.outputs.name

@description('Azure Key Vault URI.')
output keyVaultUri string = keyVault.outputs.uri

@description('Azure Cosmos DB for NoSQL account endpoint.')
output cosmosEndpoint string = cosmosDb.outputs.endpoint

@description('Runtime User-Assigned Managed Identity (id-web) client ID.')
output webIdentityClientId string = idWeb.outputs.clientId

@description('GitHub Actions OIDC deploy identity (id-deploy) client ID, or empty when disabled.')
output deployIdentityClientId string = idDeploy.?outputs.clientId ?? ''

@description('GitHub Actions OIDC deploy identity (id-deploy) principal ID, or empty when disabled.')
output deployIdentityPrincipalId string = idDeploy.?outputs.principalId ?? ''
