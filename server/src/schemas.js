import { z } from 'zod';

export const loginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(128),
});

export const roomJoinSchema = z.object({
  room: z.string().min(1).max(64),
  afterId: z.number().int().min(0).optional(),
  serverInstanceId: z.string().min(1).max(128).optional(),
});

export const roomLeaveSchema = z.object({
  room: z.string().min(1).max(64),
});

export const messageSendSchema = z.object({
  room: z.string().min(1).max(64),
  text: z.string(),
  clientId: z.string().trim().min(1).max(128).optional(),
});

export const typingSchema = z.object({
  room: z.string().min(1).max(64),
});

export const noteUpdateSchema = z.object({
  room: z.string().min(1).max(64),
  baseVersion: z.number().int().min(0),
  text: z.string().max(5000),
});

export function parsePayload(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) {
    return {
      ok: false,
      error: {
        code: 'INVALID_PAYLOAD',
        message: 'Données invalides.',
      },
    };
  }
  return { ok: true, data: result.data };
}

export function parseMessagePayload(input) {
  const parsed = parsePayload(messageSendSchema, input);
  if (!parsed.ok) {
    return parsed;
  }
  const trimmed = parsed.data.text.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: {
        code: 'EMPTY_MESSAGE',
        message: 'Le message ne peut pas être vide.',
      },
    };
  }
  if (trimmed.length > 2000) {
    return {
      ok: false,
      error: {
        code: 'MESSAGE_TOO_LONG',
        message: 'Le message ne peut pas dépasser 2 000 caractères.',
      },
    };
  }
  return {
    ok: true,
    data: {
      room: parsed.data.room,
      text: trimmed,
      clientId: parsed.data.clientId,
    },
  };
}
