// zod fixture: ESM syntax, an extensionless relative import, and a type-only export.
import * as z from 'zod';
import { Money } from './money';

export const Account = z.object({
  id: z.number().int(),
  name: z.string(),
  email: z.email(),
  avatar: z.url(),
  openedAt: z.date(),
  balance: Money,
});

export const Transfer = z.object({
  id: z.uuid(),
  accountId: z.number().int(),
  amount: Money,
  note: z.string().meta({ faker: 'finance.transactionDescription' }),
});

export type AccountT = z.infer<typeof Account>;
