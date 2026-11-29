import { Function as CloudFrontFunction, FunctionCode, FunctionRuntime } from 'aws-cdk-lib/aws-cloudfront';
import type { Construct } from 'constructs';

/**
 * Single-value viewer IP header injected by the CloudFront viewer-request Function.
 * Viewer-supplied values are unconditionally overwritten so SvelteKit (`ADDRESS_HEADER`)
 * can trust the address without parsing multi-hop X-Forwarded-For chains.
 */
export const CLIENT_IP_HEADER = 'x-client-ip';

/**
 * Viewer Host and protocol headers injected by the CloudFront viewer-request Function.
 * Because CloudFront forwards the internal ALB origin hostname as `Host`
 * (`ALL_VIEWER_EXCEPT_HOST_HEADER`), SvelteKit reads `HOST_HEADER` and `PROTOCOL_HEADER`
 * to reconstruct the canonical public origin for CSRF validation.
 */
export const VIEWER_HOST_HEADER = 'x-viewer-host';
export const VIEWER_PROTO_HEADER = 'x-viewer-proto';

/**
 * CloudFront viewer-request Function (`cloudfront-js-2.0`) that sets `x-client-ip`,
 * `x-viewer-host`, and `x-viewer-proto` from the viewer connection.
 */
export function clientIpFunction(scope: Construct, id = 'ClientIpFunction'): CloudFrontFunction {
  return new CloudFrontFunction(scope, id, {
    comment: `Inject ${CLIENT_IP_HEADER}, ${VIEWER_HOST_HEADER}, and ${VIEWER_PROTO_HEADER} from viewer`,
    runtime: FunctionRuntime.JS_2_0,
    code: FunctionCode.fromInline(
      [
        'function handler(event) {',
        '  var request = event.request;',
        `  request.headers['${CLIENT_IP_HEADER}'] = { value: event.viewer.ip };`,
        `  request.headers['${VIEWER_HOST_HEADER}'] = { value: request.headers.host ? request.headers.host.value : '' };`,
        // ViewerProtocolPolicy.REDIRECT_TO_HTTPS guarantees viewer requests reaching origin are HTTPS.
        `  request.headers['${VIEWER_PROTO_HEADER}'] = { value: 'https' };`,
        '  return request;',
        '}',
      ].join('\n'),
    ),
  });
}
