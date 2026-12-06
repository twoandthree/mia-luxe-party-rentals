// delivery-quote.js — add to booking.js. Asks the backend for the delivery fee
// once the customer enters the event address. Nothing is created in Square.
// Uses the same BOOKING_ENDPOINT as booking-submit.js.
async function getDeliveryQuote(address) {
  const res = await fetch(BOOKING_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'quote', address }),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error); // e.g. address not found or beyond 30 miles
  return data; // { miles, deliveryCents }
}

// Example: call when the address field loses focus, then include the fee in your total.
// addressInput.addEventListener('change', async () => {
//   try {
//     const q = await getDeliveryQuote(addressInput.value);
//     deliveryCents = q.deliveryCents;
//     showDelivery(`Delivery (${q.miles} mi): $${(q.deliveryCents / 100).toFixed(2)}`);
//   } catch (err) {
//     deliveryCents = null;          // block checkout until the address works
//     showDeliveryError(err.message);
//   }
//   updateTotals();
// });
//
// expectedTotalCents sent to submitBooking must include deliveryCents,
// or the backend's price check will stop the booking.
