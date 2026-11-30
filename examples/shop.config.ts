// TypeScript mock file (Node 24+ runs it directly). Run: mimic serve examples/shop.config.ts
import { defineMock, type MimicSchema } from '../src/index.js'; // in your project: from 'mimic-mock'

const money = (min: number, max: number): MimicSchema => ({ type: 'number', faker: { 'commerce.price': [{ min, max, dec: 2 }] } });

export default defineMock({
  seed: 7,
  resources: {
    customers: {
      count: 25,
      schema: {
        type: 'object',
        properties: {
          name: { type: 'string', faker: 'person.fullName' },
          email: { type: 'string', format: 'email' },
          tier: { enum: ['free', 'pro', 'enterprise'] },
          address: {
            type: 'object',
            properties: {
              street: { type: 'string', faker: 'location.streetAddress' },
              city: { type: 'string', faker: 'location.city' },
              country: { type: 'string', faker: 'location.countryCode' },
            },
          },
        },
      },
    },
    products: {
      count: 40,
      schema: {
        type: 'object',
        properties: {
          sku: { type: 'string', pattern: '^[A-Z]{3}-\\d{4}$' },
          name: { type: 'string', faker: 'commerce.productName' },
          price: money(5, 400),
          inStock: { type: 'boolean' },
        },
      },
    },
    orders: {
      count: 120,
      path: '/api/v1/orders',
      schema: {
        type: 'object',
        properties: {
          customerId: { from: 'customers.id' },
          productId: { from: 'products.id' },
          quantity: { type: 'integer', minimum: 1, maximum: 5 },
          status: { enum: ['pending', 'paid', 'shipped', 'refunded'] },
          placedAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
});
