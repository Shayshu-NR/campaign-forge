import { randomBytes } from 'node:crypto';

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const newId = () => randomBytes(9).toString('base64url');

export function str(value: unknown, name: string, max = 200, min = 1): string {
  if (typeof value !== 'string') throw new HttpError(400, `"${name}" must be text`);
  const v = value.trim();
  if (v.length < min) throw new HttpError(400, `"${name}" is required`);
  if (v.length > max) throw new HttpError(400, `"${name}" must be at most ${max} characters`);
  return v;
}

export function int(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    throw new HttpError(400, `"${name}" must be a whole number between ${min} and ${max}`);
  return value;
}

export function num(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new HttpError(400, `"${name}" must be a number`);
  return value;
}

export function obj(value: unknown, name: string): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, `"${name}" must be an object`);
  return value as Record<string, any>;
}

export function oneOf<T extends string>(value: unknown, name: string, options: readonly T[]): T {
  if (!options.includes(value as T)) throw new HttpError(400, `"${name}" must be one of: ${options.join(', ')}`);
  return value as T;
}
