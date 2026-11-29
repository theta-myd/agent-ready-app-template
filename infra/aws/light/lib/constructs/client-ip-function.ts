import { Function as CloudFrontFunction, FunctionCode, FunctionRuntime } from 'aws-cdk-lib/aws-cloudfront';
import type { Construct } from 'constructs';

/**
 * Single-value viewer IP header injected by CloudFront Functions (overwriting any viewer-supplied value).
 * Read by SvelteKit adapter-node (`ADDRESS_HEADER`) and Better Auth rate limiting.
 */
export const CLIENT_IP_HEADER = 'x-client-ip';

/**
 * Viewer Host and protocol headers injected by CloudFront Functions (overwriting any viewer-supplied values).
 * Because CloudFront rewrites `Host` to the Lambda Web Function endpoint domain via AllViewerExceptHostHeader,
 * SvelteKit reads `HOST_HEADER` and `PROTOCOL_HEADER` to validate CSRF origin checks accurately.
 */
export const VIEWER_HOST_HEADER = 'x-viewer-host';
export const VIEWER_PROTO_HEADER = 'x-viewer-proto';

/**
 * Creates a `cloudfront-js-2.0` viewer-request CloudFront Function that sets trusted
 * `x-client-ip`, `x-viewer-host`, and `x-viewer-proto` headers from the CloudFront viewer event.
 */
export function clientIpFunction(scope: Construct, id = 'ClientIpFunction'): CloudFrontFunction {
  return new CloudFrontFunction(scope, id, {
    comment: `Inject trusted ${CLIENT_IP_HEADER}, ${VIEWER_HOST_HEADER}, and ${VIEWER_PROTO_HEADER} headers`,
    runtime: FunctionRuntime.JS_2_0,
    code: FunctionCode.fromInline(
      [
        'function handler(event) {',
        '  var request = event.request;',
        `  request.headers['${CLIENT_IP_HEADER}'] = { value: event.viewer.ip };`,
        `  request.headers['${VIEWER_HOST_HEADER}'] = { value: request.headers.host ? request.headers.host.value : '' };`,
        `  request.headers['${VIEWER_PROTO_HEADER}'] = { value: 'https' };`,
        '  return request;',
        '}',
      ].join('\n'),
    ),
  });
}
