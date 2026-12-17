import { ApiError } from '../../api/transport.ts'

export function isTransientImageError(error: unknown): boolean {
  if (error instanceof ApiError) return [408, 429, 500, 502, 503, 504].includes(error.status)
  return (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) ||
    (error instanceof DOMException && (error.name === 'NetworkError' || error.name === 'TimeoutError'))
}
