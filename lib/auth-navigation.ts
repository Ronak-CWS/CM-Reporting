import { appPath } from './app-path.js';

// Only known reporting entry points may be used after authentication.
// Never redirect to an arbitrary URL supplied by a browser or provider.
export function safeReturnTo(value: unknown): '/' | '/blocked-call' {
  return value === '/blocked-call' || value === '/blocked-call/' ? '/blocked-call' : '/';
}

export function driverDestination(value: unknown): '/blocked-call' | '/cart-delivery' {
  return value === '/cart-delivery' || value === '/cart-delivery/' ? '/cart-delivery' : '/blocked-call';
}

export function driverReturnPath(path: string, destination: unknown) {
  return driverDestination(destination) === '/cart-delivery'
    ? `${path}${path.includes('?') ? '&' : '?'}returnTo=%2Fcart-delivery` : path;
}

export function withReturnTo(path: string, value: unknown) {
  const destination = safeReturnTo(value);
  return appPath(path) + (destination === '/' ? '' : `${path.includes('?') ? '&' : '?'}returnTo=${encodeURIComponent(destination)}`);
}
