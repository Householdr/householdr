import { error } from '@sveltejs/kit';
import { securityTxt } from '#lib/server/security-txt.js';
import type { RequestHandler } from './$types';

// How to report a vulnerability (ADR-0017 §11), once the operator gives a contact.
export const GET: RequestHandler = () => {
  const text = securityTxt(process.env, Temporal.Now.instant());
  if (text === null) error(404);
  return new Response(text, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
};
