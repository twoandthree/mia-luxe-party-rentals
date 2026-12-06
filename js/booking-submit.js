// booking-submit.js — drop into booking.js. Sends the cart to the Apps Script doPost.
// Send IDs and choices only; the server recomputes every price from Square.
const BOOKING_ENDPOINT = 'AKfycbyeeEsM8iBLe8EzR-l9tRHXeiDRi8PZGFjAmR1Udctg7b-gziLVpEBqzD6ju8j0ZWR11w/exec';

// Create once per checkout attempt (reuse it on retries so a double-click never double-books).
let currentBookingId = null;

// items: the MAPPED array from cartMapToItems(cart, hours), not the raw cart Map.
async function submitBooking(items, customer, event, expectedTotalCents) {
  if (!Array.isArray(items)) throw new Error('submitBooking needs cartMapToItems(cart, hours), not the raw cart.');
  if (!currentBookingId) currentBookingId = crypto.randomUUID();

  const payload = {
    bookingId: currentBookingId,
    customer: {                       // phone in E.164, e.g. +15205551234
      givenName: customer.firstName,
      familyName: customer.lastName,
      email: customer.email,
      phone: customer.phone,
    },
    event: {
      date: event.date,               // 'YYYY-MM-DD' (any day; weekdays are special requests)
      startTime: event.startTime,     // 'HH:MM', 24-hour, Phoenix time
      hours: event.hours,             // default hours for items without their own
      address: event.address,
      specialRequests: event.specialRequests || '', // from the Special requests box
    },
    // Keys must match CATALOG in the backend:
    //   { key: 'slime', tier: 'Mini'|'Signature'|'Luxe'|'Ultimate', hours, extraChildren }
    //   { key: 'nerf',  tier: 'Mini'|'Signature'|'Ultimate', hours }
    //   { key: 'connect4'|'basketpong'|'cornhole'|'jenga', hours }
    //   { key: 'table', quantity, hours, extraChairs }
    items,
    expectedTotalCents,               // your frontend total; the server rejects a mismatch
  };

  // text/plain avoids a CORS preflight, which Apps Script web apps can't answer.
  const res = await fetch(BOOKING_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();

  if (!data.ok) throw new Error(data.error);
  currentBookingId = null;            // success: next booking gets a new ID
  return data; // { specialRequest, invoiceUrl|null, invoiceNumber|null, totalCents, depositCents, balanceCents, appointmentId }
}

// Example usage:
// const items = cartMapToItems(cart, event.hours);   // always convert first
// const r = await submitBooking(items, customer, event, totalCents);
// if (r.specialRequest) {
//   showMessage("Request sent! Sheila will review your weekday request. Once she confirms, " +
//     "you'll get an email with your deposit invoice (30%, $" + (r.depositCents / 100).toFixed(2) + ").");
// } else {
//   window.location.href = r.invoiceUrl;  // Sunday: pay the 30% deposit on Square's invoice page
// }
// Your booking is a request either way: Sheila confirms it in Square.