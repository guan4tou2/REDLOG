/**
 * C3.2: the managed proxy's capture limits, as Settings holds them in
 * `httpCapture` and as the addon is started with them (REDLOG_MAX_BODY,
 * REDLOG_SKIP_BINARY_MIN in hooks/mitmproxy-addon.py).
 */
import type { RedLogConfig } from './config'

/** C3.2 capture limits. The body cap is the backlog's 5 MB. */
export const DEFAULT_MAX_BODY_BYTES = 5 * 1024 * 1024
export const DEFAULT_SKIP_BINARY_MIN_BYTES = 1024 * 1024
export const MIN_BODY_LIMIT_BYTES = 64 * 1024
/** Above this, one event with a base64 body would pass the API's 20 MiB
 *  request limit, and the event would be lost instead of cut. */
export const MAX_BODY_LIMIT_BYTES = 10 * 1024 * 1024

export interface CaptureLimits { maxBodyBytes: number; skipBinaryMinBytes: number }

/** The limits the proxy runs with: the file's values when they are whole
 *  numbers in range, the defaults otherwise. A skip threshold above the cap
 *  is the cap, since no stored body is longer. */
export function captureLimits(config: Pick<RedLogConfig, 'httpCapture'> | null | undefined): CaptureLimits {
  const http = config?.httpCapture
  const whole = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v)
  const cap = whole(http?.maxBodyBytes) && http.maxBodyBytes >= MIN_BODY_LIMIT_BYTES && http.maxBodyBytes <= MAX_BODY_LIMIT_BYTES
    ? http.maxBodyBytes : DEFAULT_MAX_BODY_BYTES
  const skipRaw = http?.skipBinaryMinBytes
  const skip = whole(skipRaw) && (skipRaw === 0 || skipRaw >= MIN_BODY_LIMIT_BYTES) ? Math.min(skipRaw, cap) : Math.min(DEFAULT_SKIP_BINARY_MIN_BYTES, cap)
  return { maxBodyBytes: cap, skipBinaryMinBytes: skip }
}
