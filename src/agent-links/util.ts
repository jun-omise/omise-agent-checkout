import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import type { Currency } from './types.js';

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(10).toString('hex')}`;
}

/** Secret bearer token. Only its hash is stored. */
export function newToken(prefix: string): string {
  return `${prefix}_${randomBytes(24).toString('base64url')}`;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

const CURRENCY_SYMBOL: Record<Currency, string> = { THB: '฿' };

/** 123450 satang -> "฿1,234.50" */
export function formatMoney(amount: number, currency: Currency): string {
  const major = amount / 100;
  const text = major.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${CURRENCY_SYMBOL[currency] ?? `${currency} `}${text}`;
}

/** Thailand has no daylight saving time: Asia/Bangkok is always UTC+7. */
export const BANGKOK_OFFSET_MINUTES = 7 * 60;

/** Start of the calendar day in Bangkok containing `now`, as a UTC Date. */
export function startOfBangkokDay(now: Date): Date {
  const local = new Date(now.getTime() + BANGKOK_OFFSET_MINUTES * 60_000);
  const startLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  return new Date(startLocal - BANGKOK_OFFSET_MINUTES * 60_000);
}

/** Start of the calendar month in Bangkok containing `now`, as a UTC Date. */
export function startOfBangkokMonth(now: Date): Date {
  const local = new Date(now.getTime() + BANGKOK_OFFSET_MINUTES * 60_000);
  const startLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1);
  return new Date(startLocal - BANGKOK_OFFSET_MINUTES * 60_000);
}

export class AgentLinksError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'AgentLinksError';
  }
}
