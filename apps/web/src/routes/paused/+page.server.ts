import { reportContact } from '#lib/server/report-contact.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = () => ({ contact: reportContact() });
