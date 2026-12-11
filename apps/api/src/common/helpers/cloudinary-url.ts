import { v2 as cloudinary, type v2 as CloudinaryType } from 'cloudinary';

/**
 * Extracts { resourceType, deliveryType, publicId } from a Cloudinary secure_url.
 * Returns null if the URL is not a recognized Cloudinary delivery URL.
 */
export function parseCloudinaryUrl(rawUrl: string): {
  resourceType: 'image' | 'video' | 'raw';
  deliveryType: 'upload' | 'authenticated' | 'private';
  publicId: string;
} | null {
  try {
    const u = new URL(rawUrl);
    if (!u.hostname.endsWith('res.cloudinary.com')) return null;

    // Path format: /<cloud_name>/<resource_type>/<delivery_type>/[v12345/]<public_id>
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length < 4) return null;

    const resourceType = parts[1] as 'image' | 'video' | 'raw';
    const deliveryType = parts[2] as 'upload' | 'authenticated' | 'private';
    if (!['image', 'video', 'raw'].includes(resourceType)) return null;
    if (!['upload', 'authenticated', 'private'].includes(deliveryType)) return null;

    let rest = parts.slice(3);
    if (rest.length > 0 && /^s--[A-Za-z0-9_-]+--$/.test(rest[0])) {
      rest = rest.slice(1);
    }
    if (rest.length > 0 && /^v\d+$/.test(rest[0])) {
      rest = rest.slice(1);
    }
    if (rest.length === 0) return null;

    return {
      resourceType,
      deliveryType,
      publicId: rest.join('/'),
    };
  } catch {
    return null;
  }
}

/**
 * Generates a short-lived signed download URL for authenticated/private Cloudinary assets.
 * Legacy public 'upload' URLs are returned as-is for backward compatibility.
 */
export function signCloudinaryAssetUrl(
  client: typeof CloudinaryType | null,
  rawUrl: string,
  expiresInSeconds = 300,
): string {
  const parsed = parseCloudinaryUrl(rawUrl);
  if (!parsed || parsed.deliveryType === 'upload') {
    return rawUrl;
  }

  const target = client ?? cloudinary;
  if (!client) {
    target.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
      api_key: process.env.CLOUDINARY_API_KEY,
      api_secret: process.env.CLOUDINARY_API_SECRET,
    });
  }

  const expiresAt = Math.floor(Date.now() / 1000) + expiresInSeconds;
  return target.utils.private_download_url(parsed.publicId, '', {
    resource_type: parsed.resourceType,
    type: parsed.deliveryType,
    expires_at: expiresAt,
  });
}
