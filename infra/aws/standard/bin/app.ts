#!/usr/bin/env bun
// CDK entry point referenced by cdk.json ("app": "bun bin/app.ts").
// Stack assembly lives in lib/app.ts so tests synthesize the exact same app.
import { App } from 'aws-cdk-lib';
import { buildApp } from '../lib/app.ts';

buildApp(new App());
