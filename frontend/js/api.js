// All backend traffic goes through here, so the hood overlay never misses a call.

import { record } from './hood.js';

export class ApiError extends Error {
  constructor(info) {
    super(info.message_verbatim || 'request failed');
    this.kind = info.kind || 'unexpected';
    this.verbatim = info.message_verbatim || '';
    this.setupStep = info.missing_setup_step || null;
  }
}

// Nothing in this game legitimately takes this long; past it, the honest thing is to
// say so rather than leave the player staring at a disabled button.
const TIMEOUT_MS = 20_000;

async function call(method, path, { body, room } = {}) {
  let res;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: abort.signal,
    });
  } catch (err) {
    throw new ApiError({
      kind: err.name === 'AbortError' ? 'timeout' : 'unreachable',
      message_verbatim: err.name === 'AbortError'
        ? `No answer from the backend after ${TIMEOUT_MS / 1000}s.`
        : `Could not reach the backend: ${err.message}`,
      missing_setup_step: 'Is the server running, and is GCP reachable?',
    });
  } finally {
    clearTimeout(timer);
  }

  let payload;
  try {
    payload = await res.json();
  } catch {
    // Not our envelope: this came from Cloud Run's own front end, before the request
    // ever reached the container. The commonest case by far is hitting max-instances,
    // which the Reactor room treats as a lesson rather than a fault.
    const body = await res.text().catch(() => '');
    const noInstance = /no available instance/i.test(body);
    throw new ApiError({
      kind: noInstance ? 'no_available_instance' : 'bad_response',
      message_verbatim: noInstance
        ? 'Cloud Run: the request was aborted because there was no available instance.'
        : `${res.status} ${res.statusText}`,
      missing_setup_step: noInstance
        ? 'This is max-instances backpressure, not a bug. Raise --max-instances to serve more at once.'
        : null,
    });
  }

  if (payload.under_the_hood) record(room || payload.under_the_hood.room, payload.under_the_hood);
  if (!payload.ok) throw new ApiError(payload.error || {});
  return payload.data;
}

export const get = (path, opts) => call('GET', path, opts);
export const post = (path, body, room) => call('POST', path, { body, room });
