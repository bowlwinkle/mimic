import * as z from 'zod';
export const Money = z.number().positive();
