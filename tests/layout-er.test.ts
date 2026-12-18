import { expect, test } from 'bun:test';
import { tableWidth } from '../ui/layout-er.ts';

test('a field of a named enum is as wide as its name, not as all its values', () => {
  const values = ['WAITING_FOR_PAYMENT', 'PAID_AND_CONFIRMED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_STUDIO', 'REFUNDED_IN_FULL', 'NO_SHOW_AT_CLASS'];
  const plain = { id: 'bookings', fields: [{ name: 'status', type: 'booking_status' }] };
  const withEnum = { id: 'bookings', fields: [{ name: 'status', type: 'booking_status', enumValues: values }] };
  expect(tableWidth(withEnum as never)).toBe(tableWidth(plain as never));
});
