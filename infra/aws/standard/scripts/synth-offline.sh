#!/usr/bin/env bash
# Synthesize CloudFormation templates without touching AWS credentials or lookups.
# Fails automatically if cdk-nag reports any unacknowledged AwsSolutions violations.
# Usage: scripts/synth-offline.sh [-c env=prod -c domainName=...]
set -euo pipefail
cd "$(dirname "$0")/.."

unset AWS_PROFILE AWS_DEFAULT_PROFILE AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN \
  AWS_WEB_IDENTITY_TOKEN_FILE AWS_ROLE_ARN AWS_CONTAINER_CREDENTIALS_FULL_URI AWS_CONTAINER_CREDENTIALS_RELATIVE_URI \
  CDK_DEFAULT_ACCOUNT
export AWS_CONFIG_FILE=/dev/null
export AWS_SHARED_CREDENTIALS_FILE=/dev/null
export AWS_EC2_METADATA_DISABLED=true
export CDK_DISABLE_VERSION_CHECK=1
export CDK_DISABLE_CLI_TELEMETRY=true

exec ./node_modules/.bin/cdk synth --no-lookups --no-notices --quiet "$@"
