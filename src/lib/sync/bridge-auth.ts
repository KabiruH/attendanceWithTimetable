// src/lib/sync/bridge-auth.ts
// The school's bridge proves who it is with the key in ERP_BRIDGE_KEY,
// sent as the header  x-bridge-key.

import { timingSafeEqual } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';

export function isBridgeConfigured(): boolean {
  return !!process.env.ERP_BRIDGE_KEY;
}

/** Returns an error response if the request is not from this school's bridge, otherwise null. */
export function rejectUnlessBridge(req: NextRequest): NextResponse | null {
  const expected = process.env.ERP_BRIDGE_KEY;
  if (!expected) {
    return NextResponse.json({ error: 'ERP_BRIDGE_KEY is not set on this TAMS deployment' }, { status: 503 });
  }
  const given = req.headers.get('x-bridge-key') ?? '';
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return NextResponse.json({ error: 'Invalid bridge key' }, { status: 401 });
  }
  return null;
}