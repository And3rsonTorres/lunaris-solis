import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Env-driven Android Digital Asset Links endpoint for Trusted Web Activity (TWA).
 * Configure ANDROID_PACKAGE_NAME and comma-separated ANDROID_SHA256_CERT_FINGERPRINTS
 * (include BOTH Google Play App Signing SHA-256 and your local upload key SHA-256)
 * in Vercel project settings — zero hardcoded signing keys in git.
 */
export function GET() {
  const pkg = (process.env.ANDROID_PACKAGE_NAME || '').trim();
  const fingerprints = (process.env.ANDROID_SHA256_CERT_FINGERPRINTS || '')
    .split(',')
    .map((fp) => fp.trim().toUpperCase())
    .filter((fp) => /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/.test(fp));

  const statements =
    pkg && fingerprints.length > 0
      ? [
          {
            relation: ['delegate_permission/common.handle_all_urls'],
            target: {
              namespace: 'android_app',
              package_name: pkg,
              sha256_cert_fingerprints: fingerprints,
            },
          },
        ]
      : [];

  return NextResponse.json(statements, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    },
  });
}
