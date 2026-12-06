/**
 * Mia Luxe Party Rentals — Square booking backend v5 (Google Apps Script)
 *
 * Every day can be requested. Square Appointments is the calendar: it applies Sheila's
 * bookable hours, existing bookings (including pending ones), the 2-hour cleanup gap,
 * the 7-day minimum notice and the 180-day maximum.
 *
 * doPost (booking from booking.js):
 *   1. Re-validates the cart on the server (never trust browser prices)
 *   2. Inside a lock: rejects all-day-blocked dates (Google Calendar) and checks the
 *      start time is still open in Square
 *   3. Finds or creates the Square customer, then creates the appointment (PENDING)
 *   4. Creates the itemized Square order (prices locked in now)
 *   5. SUNDAY  -> creates + sends the deposit invoice right away (30% due today)
 *      WEEKDAY -> special request: NO invoice yet. syncBookingRequests() sends it
 *                 automatically once Sheila accepts the appointment in Square.
 *   6. Mirrors the event to Google Calendar ("[Deposit pending]" or "[Special request]")
 *
 * syncBookingRequests (time trigger, every 10 min; run installRequestSyncTrigger once):
 *   - Accepted special request -> creates + sends the deposit invoice, renames the calendar event
 *   - Declined/canceled request -> cancels the order and any unpaid invoice, deletes the
 *     calendar event. If a deposit was already paid, it emails NOTIFY_EMAIL to refund by hand.
 *
 * doGet availability (add one line to your doGet, see availabilityRouter_ below):
 *   ?action=month&month=YYYY-MM&hours=N -> every day of the month with its open start times
 *
 * SETUP (Project Settings > Script properties):
 *   SQUARE_ACCESS_TOKEN  kept fresh by square-oauth.gs (keep that file)
 *   SQUARE_ENV           "production"
 *   CALENDAR_ID          the Google Calendar you already read in doGet
 *   NOTIFY_EMAIL         (optional) where decline-after-payment alerts go; defaults to your Google account
 *
 * Deploy > Manage deployments > edit > New version (Execute as: Me, Who has access: Anyone).
 */

// ---------- Config ----------
const SQUARE_VERSION = '2025-01-23';
const LOCATION_ID = 'L8V2XMEH5X145';
const TZ = 'America/Phoenix';
const DEPOSIT_PERCENT = '30';
const MIN_HOURS = 2;
const STANDARD_DAY = 7;        // Sunday ('u' format: Mon=1 ... Sun=7). Other days are special requests.
const MAX_SPECIAL_REQUEST_CHARS = 1000;
// Opening hours, the cleanup gap, lead time and the 180-day limit now come from Square.

// ---------- Square Appointments ----------
const EVENT_SERVICE = {               // "Party Rental Event" variations by event length (hours)
  2: 'FUEF5LI4B3FGZ3Y3OCZMDJ5X',
  3: 'TNQSSAC4HKAAOHB72EOVV6CU',
  4: 'NZZM62MISVZZUVW7JR2KDM37',
  5: '7QEZF7AHMB7ICJWVT2N363BC',
  6: '3KHCFESR2KJYY7ORKKVDYJYD',
};
const BOOKABLE_TEAM_MEMBER = 'TModZa_mozquyyXw'; // Sheila
const BLOCK_ON_ALL_DAY_EVENTS = true;  // an all-day event in CALENDAR_ID blocks that date (matches doGet allDayBlocked)
const MIRROR_TO_CALENDAR = true;       // keep adding events so your calendar (and doGet's old busy check) stay right

// Catalog IDs (from mia-luxe-rental-ids.csv)
const CATALOG = {
  slime: {
    maxHours: 4,
    tiers: {
      Mini:      'VIRT45TXDHO42DAFBKF25BF4',
      Signature: 'TUW7OTUNNWO5YB6J3JQGQZR6',
      Luxe:      'CPZILJE3XYKK5IOAJFFU5WU7',
      Ultimate:  'UY2NGHEPAPLRZK4DIJG7E3V5',
    },
    extraChildModifier: 'ZMZU7BO3S4N65MWP42TTOH77', // $10 each
    maxExtraChildren: 4,
    noExtraChildrenTiers: ['Ultimate'],               // Ultimate is capped at 25
  },
  nerf: {
    maxHours: 4,
    tiers: {
      Mini:      'EYLUOUVOEXJ2O5MHIENF7YFW',
      Signature: 'I7ZJUY6ZS23VSFMDE62XCW5B',
      Ultimate:  'KBXZYXSLTLIVUOYSZL5H6YIP',
    },
  },
  games: { // giant games: count toward Mix & Match
    connect4:   { id: 'HTGV4RI3X66ZD2LVFLEFRP5F', baseCents: 3500, name: 'Giant Connect 4' },
    basketpong: { id: 'XRPTM3A5BK5WSEYXIGTAKECW', baseCents: 2500, name: 'Basket Pong' },
    cornhole:   { id: 'V4IOQW3QX56YX4VS6W2JUNTJ', baseCents: 3500, name: 'Corn Hole' },
    jenga:      { id: 'SHDOKUZTPC3SMQEQASRLKOFW', baseCents: 2500, name: 'Giant Jenga' },
  },
  gameMaxHours: 4,
  table: {
    id: '7BUWA5SC55ATHPKATLGGPZPN',
    maxHours: 6,
    maxTables: 5,
    includedChairsPerTable: 8,
    extraChairModifier: '6W74LTJYG3WJONLS2422QFRX', // $1.75 each
    maxTotalChairs: 40, // included + extra; change if you meant 40 *extra* chairs
  },
  // Extra Time modifiers, keyed by number of extra hours
  extraTime4: { 1: '2UV6THDHMOCXWH7UMPVLWLJV', 2: 'HWV6YXL5OGNKZ4MJCEH3CLNX' },            // $10/hr per item
  extraTime6: { 1: 'TSSYZTOGIR27BX7EQC2VRXKV', 2: 'MOMBQPSUOENT7WBKBPZ7C2MM',
                3: '6XPNOS5FRAP44YAPJIXSWIZ2', 4: 'NPG7UTVGYG3WQGIH7ZGPSWN5' },              // table
  gameExtraHourCatalogCents: 1000, // what the Extra Time modifier charges per game per hour
  mixMatchDiscountId: 'YFY2HJVBD2DDLYZP4ESIEFK6',
};

// Mix & Match: number of games -> bundle price for 2 hours + price per extra hour (whole bundle)
const MIX_MATCH = {
  2: { baseCents: 4000,  perExtraHourCents: 1500 },
  3: { baseCents: 7500,  perExtraHourCents: 2000 },
  4: { baseCents: 11000, perExtraHourCents: 3000 },
};

// ---------- Delivery ----------
// Driving distance from the warehouse, rounded up to a tenth of a mile.
// Up to 15 mi = $35, up to 20 mi = $45, up to 30 mi = $60, beyond 30 mi = not delivered.
const DELIVERY_ORIGIN = '6207 S Earp Wash Ln, Tucson, AZ 85706';
const DELIVERY_TIERS = [
  { maxMiles: 15, feeCents: 3500 },
  { maxMiles: 20, feeCents: 4500 },
  { maxMiles: 30, feeCents: 6000 },
];

// Returns { miles, feeCents }. Throws UserError if the address can't be found or is out of range.
function getDeliveryQuote_(address) {
  if (!address || String(address).trim().length < 8) {
    throw new UserError('Please enter the full event address.');
  }
  const addr = String(address).trim();
  const cache = CacheService.getScriptCache();
  const cacheKey = 'dist_' + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, addr.toLowerCase()));
  let miles = Number(cache.get(cacheKey));

  if (!miles) {
    let route;
    try {
      const res = Maps.newDirectionFinder()
        .setOrigin(DELIVERY_ORIGIN)
        .setDestination(addr)
        .setMode(Maps.DirectionFinder.Mode.DRIVING)
        .getDirections();
      route = res.routes && res.routes[0];
    } catch (err) {
      console.error('Maps lookup failed: ' + err);
    }
    if (!route) throw new UserError("We couldn't find that address. Please check it and try again.");
    const meters = route.legs.reduce(function (sum, leg) { return sum + leg.distance.value; }, 0);
    miles = Math.ceil(meters / 1609.344 * 10) / 10;
    cache.put(cacheKey, String(miles), 21600); // 6 hours
  }

  const tier = DELIVERY_TIERS.find(function (t) { return miles <= t.maxMiles; });
  if (!tier) {
    throw new UserError('That address is ' + miles + ' miles away. We deliver within 30 miles of Tucson. Please call or text us.');
  }
  return { miles: miles, feeCents: tier.feeCents };
}

// ---------- Entry point ----------
function doPost(e) {
  let booking;
  try {
    booking = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'Invalid request.' });
  }

  // Delivery quote for the form: { action: 'quote', address } -> { ok, miles, deliveryCents }
  if (booking.action === 'quote') {
    try {
      const q = getDeliveryQuote_(booking.address);
      return json_({ ok: true, miles: q.miles, deliveryCents: q.feeCents });
    } catch (err) {
      return json_({ ok: false, error: err instanceof UserError ? err.message : 'Could not get a delivery quote.' });
    }
  }

  // Replay protection: the same bookingId always returns the same result.
  const props = PropertiesService.getScriptProperties();
  const doneKey = 'booking_' + booking.bookingId;
  const prior = props.getProperty(doneKey);
  if (prior) return json_(JSON.parse(prior));

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return json_({ ok: false, error: 'Busy, please try again.' });

  let orderForCleanup = null;
  let apptForCleanup = null;
  try {
    const v = validate_(booking);                       // throws UserError
    v.delivery = getDeliveryQuote_(booking.event.address); // throws UserError if out of range
    if (BLOCK_ON_ALL_DAY_EVENTS && isDayBlocked_(v.start)) {
      throw new UserError('That date is unavailable. Please pick another date.');
    }
    const variationId = EVENT_SERVICE[v.hours];
    if (!isSquareSlotOpen_(booking.event.date, v.start, variationId)) {
      throw new UserError('That time was just booked. Please pick another time.');
    }

    const customerId = findOrCreateCustomer_(booking);
    const appt = createAppointment_(booking, v, customerId, variationId);
    apptForCleanup = appt;
    const orderBody = buildOrder_(booking, v, customerId);
    const order = square_('post', '/v2/orders', {
      idempotency_key: booking.bookingId + '-order',
      order: orderBody,
    }).order;
    orderForCleanup = order;

    const totalCents = Number(order.total_money.amount);
    if (booking.expectedTotalCents != null && Number(booking.expectedTotalCents) !== totalCents) {
      throw new UserError('Price check failed (site: ' + booking.expectedTotalCents +
        ', Square: ' + totalCents + '). Please refresh and try again.');
    }

    const depositEstimate = Math.round(totalCents * Number(DEPOSIT_PERCENT) / 100);
    const record = {
      bookingId: booking.bookingId,
      appointmentId: appt.id,
      orderId: order.id,
      customerId: customerId,
      date: booking.event.date,
      startIso: v.start.toISOString(),
      endIso: v.end.toISOString(),
      address: booking.event.address || '',
      special: v.special,
      invoiceId: null,
      calEventId: null,
      name: (booking.customer.givenName + ' ' + (booking.customer.familyName || '')).trim(),
    };

    let invoice = null;
    if (!v.special) {
      invoice = createAndPublishInvoice_(record);
      record.invoiceId = invoice.id;
    }
    orderForCleanup = null; // the appointment + record now own the order
    apptForCleanup = null;  // booking is complete

    if (MIRROR_TO_CALENDAR) {
      try { record.calEventId = addCalendarEvent_(booking, v, invoice, appt); }
      catch (e) { console.error('Calendar mirror failed (booking is still in Square): ' + e); }
    }
    saveRecord_(record);
    CacheService.getScriptCache().remove(monthCacheKey_(booking.event.date.slice(0, 7), v.hours));

    let depositCents = depositEstimate;
    if (invoice) {
      const deposit = invoice.payment_requests.find(function (p) { return p.request_type === 'DEPOSIT'; });
      if (deposit && deposit.computed_amount_money) depositCents = Number(deposit.computed_amount_money.amount);
    }

    const result = {
      ok: true,
      specialRequest: v.special,          // true -> no invoice yet; Sheila reviews first
      invoiceUrl: invoice ? invoice.public_url : null,
      invoiceNumber: invoice ? invoice.invoice_number : null,
      totalCents: totalCents,
      depositCents: depositCents,
      balanceCents: totalCents - depositCents,
      deliveryCents: v.delivery.feeCents,
      deliveryMiles: v.delivery.miles,
      appointmentId: appt.id,
      appointmentStatus: appt.status,     // PENDING until Sheila accepts
    };
    props.setProperty(doneKey, JSON.stringify(result));
    return json_(result);
  } catch (err) {
    if (orderForCleanup) cancelOrder_(orderForCleanup);
    if (apptForCleanup) cancelAppointment_(apptForCleanup);
    console.error(err && err.stack || err);
    const msg = err instanceof UserError ? err.message : 'Something went wrong creating your booking. Please call or text us.';
    return json_({ ok: false, error: msg });
  } finally {
    lock.releaseLock();
  }
}

// ---------- Validation ----------
function UserError(message) { this.message = message; }
UserError.prototype = Object.create(Error.prototype);

function validate_(b) {
  if (!b.bookingId || !/^[A-Za-z0-9-]{8,60}$/.test(b.bookingId)) throw new UserError('Missing booking ID.');
  const c = b.customer || {};
  if (!c.email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.email)) throw new UserError('A valid email is required.');
  if (!c.givenName) throw new UserError('First name is required.');

  const ev = b.event || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ev.date) || !/^\d{2}:\d{2}$/.test(ev.startTime)) throw new UserError('Pick a date and time.');
  const hours = Number(ev.hours);
  if (!(hours >= MIN_HOURS)) throw new UserError('Minimum rental is 2 hours.');
  if (!EVENT_SERVICE[hours]) throw new UserError('Events can be 2 to 6 whole hours.');

  // Phoenix has no DST, so a fixed -07:00 offset is safe.
  const start = new Date(ev.date + 'T' + ev.startTime + ':00-07:00');
  const end = new Date(start.getTime() + hours * 3600 * 1000);
  const special = Utilities.formatDate(start, TZ, 'u') !== String(STANDARD_DAY);
  const notes = String(ev.specialRequests || '').trim();
  if (notes.length > MAX_SPECIAL_REQUEST_CHARS) throw new UserError('Special requests: please keep it under 1,000 characters.');
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  if (ev.date <= today) throw new UserError('Please pick a future date.');

  const items = b.items || [];
  if (!items.length) throw new UserError('Your cart is empty.');

  let games = 0, tables = 0, extraChairs = 0;
  items.forEach(function (it) {
    const h = Number(it.hours || hours);
    if (h < MIN_HOURS || h % 1 !== 0) throw new UserError('Hours must be whole hours, 2 minimum.');
    if (it.key === 'slime' || it.key === 'nerf') {
      const cfg = CATALOG[it.key];
      if (!cfg.tiers[it.tier]) throw new UserError('Unknown package.');
      if (h > cfg.maxHours) throw new UserError('Maximum rental is 4 hours.');
      const kids = Number(it.extraChildren || 0);
      if (kids) {
        if (it.key !== 'slime' || cfg.noExtraChildrenTiers.indexOf(it.tier) >= 0 || kids > cfg.maxExtraChildren)
          throw new UserError('Extra children: up to 4 on Mini, Signature or Luxe Slime Bar.');
      }
    } else if (CATALOG.games[it.key]) {
      if (h > CATALOG.gameMaxHours) throw new UserError('Maximum rental is 4 hours.');
      games += Number(it.quantity || 1);
    } else if (it.key === 'table') {
      if (h > CATALOG.table.maxHours) throw new UserError('Maximum table rental is 6 hours.');
      tables += Number(it.quantity || 1);
      extraChairs += Number(it.extraChairs || 0);
    } else {
      throw new UserError('Unknown item.');
    }
  });
  if (tables > CATALOG.table.maxTables) throw new UserError('Maximum 5 tables.');
  if (extraChairs && !tables) throw new UserError('Extra chairs need a table.');
  if (tables * CATALOG.table.includedChairsPerTable + extraChairs > CATALOG.table.maxTotalChairs)
    throw new UserError('Maximum 40 chairs.');
  if (games > 4) throw new UserError('Maximum 4 giant games.');
  const gameHours = items.filter(function (it) { return CATALOG.games[it.key]; })
    .map(function (it) { return Number(it.hours || hours); });
  if (gameHours.length && Math.max.apply(null, gameHours) !== Math.min.apply(null, gameHours))
    throw new UserError('Giant games in one booking must share the same hours.');

  return { start: start, end: end, hours: hours, games: games, gameHours: gameHours[0] || hours, today: today,
    special: special, notes: notes };
}

// ---------- Availability ----------
// Square is the authority for timed conflicts: availability search already accounts for
// existing bookings (including PENDING ones), the 2-hour transition time on the service,
// Sheila's bookable hours and the 7-day minimum lead time in your booking settings.
function isSquareSlotOpen_(date, start, variationId) {
  const res = square_('post', '/v2/bookings/availability/search', {
    query: {
      filter: {
        start_at_range: { start_at: date + 'T00:00:00-07:00', end_at: date + 'T23:59:59-07:00' },
        location_id: LOCATION_ID,
        segment_filters: [{
          service_variation_id: variationId,
          team_member_id_filter: { any: [BOOKABLE_TEAM_MEMBER] },
        }],
      },
    },
  });
  return (res.availabilities || []).some(function (a) {
    return new Date(a.start_at).getTime() === start.getTime();
  });
}

// Same rule as doGet's allDayBlocked: any all-day event on CALENDAR_ID blocks the date.
function isDayBlocked_(start) {
  const cal = CalendarApp.getCalendarById(PropertiesService.getScriptProperties().getProperty('CALENDAR_ID'));
  return cal.getEventsForDay(start).some(function (ev) { return ev.isAllDayEvent(); });
}

// ---------- Square: appointment ----------
function createAppointment_(b, v, customerId, variationId) {
  const version = square_('get', '/v2/catalog/object/' + variationId).object.version;
  return square_('post', '/v2/bookings', {
    idempotency_key: b.bookingId + '-appt',
    booking: {
      location_id: LOCATION_ID,
      customer_id: customerId,
      start_at: v.start.toISOString(),
      customer_note: ((v.special ? 'SPECIAL REQUEST (weekday). Deposit invoice is sent when you accept. | ' : '') +
        itemSummary_(b) + (b.event.address ? ' | ' + b.event.address : '') +
        (v.notes ? ' | Notes: ' + v.notes : '')).slice(0, 4000),
      appointment_segments: [{
        service_variation_id: variationId,
        service_variation_version: version,
        team_member_id: BOOKABLE_TEAM_MEMBER,
        duration_minutes: v.hours * 60,
      }],
    },
  }).booking;
}

function cancelAppointment_(appt) {
  try {
    square_('post', '/v2/bookings/' + appt.id + '/cancel', {
      idempotency_key: appt.id + '-cancel',
      booking_version: appt.version,
    });
  } catch (e) { console.error('Appointment cancel failed: ' + e); }
}

// ---------- Square: customer ----------
function findOrCreateCustomer_(b) {
  const c = b.customer;
  const email = c.email.trim().toLowerCase();
  const found = square_('post', '/v2/customers/search', {
    query: { filter: { email_address: { exact: email } } },
    limit: 1,
  });
  if (found.customers && found.customers.length) return found.customers[0].id;

  const body = {
    idempotency_key: b.bookingId + '-cust',
    given_name: c.givenName,
    family_name: c.familyName || undefined,
    email_address: email,
    reference_id: 'web-booking',
  };
  if (c.phone) body.phone_number = c.phone; // E.164 like +15205551234 avoids validation errors
  return square_('post', '/v2/customers', body).customer.id;
}

// ---------- Square: order ----------
function extraHourMods_(table, extra, maxExtra) {
  if (extra <= 0) return [];
  if (extra > maxExtra || !table[extra]) throw new UserError('Too many extra hours.');
  return [{ catalog_object_id: table[extra], quantity: '1' }];
}

function buildOrder_(b, v, customerId) {
  const lineItems = [];
  const gameUids = [];
  let gameGrossCents = 0;
  let n = 0;

  b.items.forEach(function (it) {
    const h = Number(it.hours || v.hours);
    const extra = h - MIN_HOURS;
    const note = h + ' hours';

    if (it.key === 'slime' || it.key === 'nerf') {
      const cfg = CATALOG[it.key];
      const mods = extraHourMods_(CATALOG.extraTime4, extra, 2);
      const kids = Number(it.extraChildren || 0);
      if (kids) mods.push({ catalog_object_id: cfg.extraChildModifier, quantity: String(kids) });
      lineItems.push({ uid: 'li' + (n++), catalog_object_id: cfg.tiers[it.tier], quantity: '1',
                       modifiers: mods, note: note });
    } else if (CATALOG.games[it.key]) {
      const g = CATALOG.games[it.key];
      const qty = Number(it.quantity || 1);
      const uid = 'li' + (n++);
      lineItems.push({ uid: uid, catalog_object_id: g.id, quantity: String(qty),
                       modifiers: extraHourMods_(CATALOG.extraTime4, extra, 2), note: note });
      gameUids.push(uid);
      gameGrossCents += qty * (g.baseCents + extra * CATALOG.gameExtraHourCatalogCents);
    } else if (it.key === 'table') {
      // One line per table so the extra-chair quantity is not multiplied by the table count.
      const qty = Number(it.quantity || 1);
      for (let i = 0; i < qty; i++) {
        const mods = extraHourMods_(CATALOG.extraTime6, extra, 4);
        if (i === 0 && Number(it.extraChairs || 0) > 0)
          mods.push({ catalog_object_id: CATALOG.table.extraChairModifier, quantity: String(it.extraChairs) });
        lineItems.push({ uid: 'li' + (n++), catalog_object_id: CATALOG.table.id, quantity: '1',
                         modifiers: mods, note: note });
      }
    }
  });

  const order = {
    location_id: LOCATION_ID,
    customer_id: customerId,
    reference_id: b.bookingId.slice(0, 40),
    source: { name: 'Website booking' },
    line_items: lineItems,
  };

  // Mix & Match: games are rung up at catalog price, then one saved discount
  // brings the giant-game lines down to the bundle price.
  const deal = MIX_MATCH[v.games];
  if (deal) {
    const extra = v.gameHours - MIN_HOURS;
    const bundleCents = deal.baseCents + extra * deal.perExtraHourCents;
    const discountCents = gameGrossCents - bundleCents;
    if (discountCents > 0) {
      order.discounts = [{
        uid: 'mixmatch',
        catalog_object_id: CATALOG.mixMatchDiscountId,
        amount_money: { amount: discountCents, currency: 'USD' },
        scope: 'LINE_ITEM',
      }];
      lineItems.forEach(function (li) {
        if (gameUids.indexOf(li.uid) >= 0) li.applied_discounts = [{ discount_uid: 'mixmatch' }];
      });
    }
  }

  const deliveryCents = v.delivery ? v.delivery.feeCents : 0;
  if (deliveryCents > 0) {
    order.service_charges = [{
      uid: 'delivery',
      name: 'Delivery fee (' + v.delivery.miles + ' mi)',
      amount_money: { amount: deliveryCents, currency: 'USD' },
      calculation_phase: 'SUBTOTAL_PHASE',
      taxable: false,
    }];
  }
  return order;
}

function cancelOrder_(order) {
  try {
    square_('put', '/v2/orders/' + order.id, {
      idempotency_key: order.id + '-cancel',
      order: { location_id: LOCATION_ID, version: order.version, state: 'CANCELED' },
    });
  } catch (e) { console.error('Order cancel failed: ' + e); }
}

// ---------- Square: invoice ----------
function createAndPublishInvoice_(r) {
  const start = new Date(r.startIso), end = new Date(r.endIso);
  const prettyDate = Utilities.formatDate(start, TZ, 'EEEE, MMMM d, yyyy');
  const prettyTime = Utilities.formatDate(start, TZ, 'h:mm a') + '–' + Utilities.formatDate(end, TZ, 'h:mm a');
  const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');

  const created = square_('post', '/v2/invoices', {
    idempotency_key: r.bookingId + '-inv',
    invoice: {
      location_id: LOCATION_ID,
      order_id: r.orderId,
      primary_recipient: { customer_id: r.customerId },
      title: 'Party rental – ' + prettyDate,
      description: 'Event: ' + prettyDate + ', ' + prettyTime +
        (r.address ? '\nAddress: ' + r.address : '') +
        '\nA 30% deposit reserves your date. The balance is due on the day of your event.',
      sale_or_service_date: r.date,
      delivery_method: 'EMAIL',
      payment_requests: [
        { request_type: 'DEPOSIT', percentage_requested: DEPOSIT_PERCENT, due_date: today },
        { request_type: 'BALANCE', due_date: r.date },
      ],
      accepted_payment_methods: {
        card: true, square_gift_card: false, bank_account: false,
        buy_now_pay_later: false, cash_app_pay: false,
      },
    },
  }).invoice;

  return square_('post', '/v2/invoices/' + created.id + '/publish', {
    idempotency_key: r.bookingId + '-pub',
    version: created.version,
  }).invoice;
}

// ---------- Request records (Script properties, one per pending appointment) ----------
function saveRecord_(r) {
  PropertiesService.getScriptProperties().setProperty('req_' + r.appointmentId, JSON.stringify(r));
}
function deleteRecord_(r) {
  PropertiesService.getScriptProperties().deleteProperty('req_' + r.appointmentId);
}
function allRecords_() {
  const all = PropertiesService.getScriptProperties().getProperties();
  return Object.keys(all).filter(function (k) { return k.indexOf('req_') === 0; })
    .map(function (k) { return JSON.parse(all[k]); });
}

// ---------- Sync: act on Sheila's accept / decline ----------
function syncBookingRequests() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
    allRecords_().forEach(function (r) {
      try {
        const appt = square_('get', '/v2/bookings/' + r.appointmentId).booking;
        if (appt.status === 'ACCEPTED') {
          if (!r.invoiceId) {                       // special request just approved
            const inv = createAndPublishInvoice_(r);
            r.invoiceId = inv.id;
            renameCalendarEvent_(r, '[Deposit pending] ', 'Invoice #' + inv.invoice_number + '\n' + inv.public_url);
            console.log('Approved ' + r.name + ' ' + r.date + ': sent invoice #' + inv.invoice_number);
          }
          if (r.date < today) deleteRecord_(r);     // event is over, stop tracking
          else saveRecord_(r);
        } else if (appt.status === 'PENDING') {
          if (r.date < today) console.log('Still pending after event date: ' + r.name + ' ' + r.date);
        } else {                                    // DECLINED, CANCELLED_BY_SELLER, CANCELLED_BY_CUSTOMER, NO_SHOW
          if (appt.status === 'NO_SHOW') { deleteRecord_(r); return; }
          releaseRequest_(r, appt.status);
          deleteRecord_(r);
        }
      } catch (e) {
        console.error('Sync failed for ' + r.appointmentId + ': ' + e);
      }
    });
  } finally {
    lock.releaseLock();
  }
}

function releaseRequest_(r, status) {
  let paidNote = '';
  if (r.invoiceId) {
    const inv = square_('get', '/v2/invoices/' + r.invoiceId).invoice;
    if (inv.status === 'UNPAID' || inv.status === 'SCHEDULED') {
      square_('post', '/v2/invoices/' + inv.id + '/cancel', { version: inv.version });
    } else if (inv.status === 'DRAFT') {
      square_('delete', '/v2/invoices/' + inv.id + '?version=' + inv.version);
    } else if (inv.status !== 'CANCELED') {
      paidNote = 'Invoice #' + inv.invoice_number + ' is ' + inv.status + '. Refund the customer in Square if needed.';
    }
  }
  if (!paidNote) {
    try {
      const order = square_('get', '/v2/orders/' + r.orderId).order;
      if (order.state === 'OPEN') cancelOrder_(order);
    } catch (e) { console.error('Order cancel failed: ' + e); }
  }
  deleteCalendarEvent_(r);
  console.log('Released ' + r.name + ' ' + r.date + ' (' + status + ')' + (paidNote ? ' ' + paidNote : ''));
  if (paidNote) {
    const to = PropertiesService.getScriptProperties().getProperty('NOTIFY_EMAIL') || Session.getEffectiveUser().getEmail();
    MailApp.sendEmail(to, 'Booking ' + status.toLowerCase() + ' after payment: ' + r.name + ' ' + r.date,
      r.name + "'s booking for " + r.date + ' is ' + status + '.\n' + paidNote);
  }
}

function installRequestSyncTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'syncBookingRequests'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('syncBookingRequests').timeBased().everyMinutes(10).create();
  console.log('Request sync runs every 10 minutes.');
}

// ---------- doGet availability ----------
// In your doGet, right after the OAuth line, add:
//   if (e.parameter.action) return availabilityRouter_(e);
function availabilityRouter_(e) {
  try {
    if (e.parameter.action === 'month') {
      const month = String(e.parameter.month || '');
      const hours = Number(e.parameter.hours || MIN_HOURS);
      if (!/^\d{4}-\d{2}$/.test(month)) throw new UserError('Bad month.');
      if (!EVENT_SERVICE[hours]) throw new UserError('Events can be 2 to 6 whole hours.');
      return json_({ ok: true, month: month, hours: hours, days: monthAvailability_(month, hours) });
    }
    throw new UserError('Unknown action.');
  } catch (err) {
    console.error('Availability failed: ' + (err && err.stack || err));
    return json_({ ok: false, error: err instanceof UserError ? err.message : 'Could not load availability.' });
  }
}

function monthCacheKey_(month, hours) { return 'avail_' + month + '_' + hours; }

function monthAvailability_(month, hours) {
  const cache = CacheService.getScriptCache();
  const key = monthCacheKey_(month, hours);
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);

  const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7));
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const first = month + '-01', last = month + '-' + ('0' + daysInMonth).slice(-2);
  const nextFirst = Utilities.formatDate(new Date(Date.UTC(y, m, 1, 12)), 'UTC', 'yyyy-MM-dd');

  // Square rejects searches that start in the past, so start no earlier than a few minutes from now.
  const monthEnd = new Date(nextFirst + 'T00:00:00-07:00');
  const searchStart = new Date(Math.max(new Date(first + 'T00:00:00-07:00').getTime(), Date.now() + 5 * 60 * 1000));
  const res = searchStart >= monthEnd ? {} : square_('post', '/v2/bookings/availability/search', {
    query: { filter: {
      start_at_range: { start_at: searchStart.toISOString(), end_at: monthEnd.toISOString() },
      location_id: LOCATION_ID,
      segment_filters: [{ service_variation_id: EVENT_SERVICE[hours],
        team_member_id_filter: { any: [BOOKABLE_TEAM_MEMBER] } }],
    } },
  });
  const times = {};
  (res.availabilities || []).forEach(function (a) {
    const d = new Date(a.start_at);
    const date = Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
    (times[date] = times[date] || []).push(Utilities.formatDate(d, TZ, 'HH:mm'));
  });

  const blocked = BLOCK_ON_ALL_DAY_EVENTS ? blockedDates_(first, nextFirst) : {};
  const days = [];
  for (let i = 1; i <= daysInMonth; i++) {
    const date = month + '-' + ('0' + i).slice(-2);
    const dow = new Date(date + 'T12:00:00-07:00');
    days.push({
      date: date,
      special: Utilities.formatDate(dow, TZ, 'u') !== String(STANDARD_DAY),
      blocked: !!blocked[date],
      times: blocked[date] ? [] : (times[date] || []).sort(),
    });
  }
  cache.put(key, JSON.stringify(days), 300); // 5 minutes
  return days;
}

function blockedDates_(firstDate, nextFirstDate) {
  const cal = CalendarApp.getCalendarById(PropertiesService.getScriptProperties().getProperty('CALENDAR_ID'));
  const out = {};
  cal.getEvents(new Date(firstDate + 'T00:00:00-07:00'), new Date(nextFirstDate + 'T00:00:00-07:00'))
    .filter(function (ev) { return ev.isAllDayEvent(); })
    .forEach(function (ev) {
      for (let d = new Date(ev.getAllDayStartDate()); d < ev.getAllDayEndDate(); d.setDate(d.getDate() + 1)) {
        out[Utilities.formatDate(d, TZ, 'yyyy-MM-dd')] = true;
      }
    });
  return out;
}

// ---------- Google Calendar (mirror) ----------
function itemSummary_(b) {
  return b.items.map(function (it) {
    if (it.tier) return it.tier + ' ' + (it.key === 'slime' ? 'Slime Bar' : 'Nerf Battle Station');
    if (CATALOG.games[it.key]) return CATALOG.games[it.key].name;
    if (it.key === 'table') return (it.quantity || 1) + ' table(s)' + (it.extraChairs ? ' + ' + it.extraChairs + ' chairs' : '');
    return it.key;
  }).join(', ');
}

function addCalendarEvent_(b, v, invoice, appt) {
  const cal = CalendarApp.getCalendarById(PropertiesService.getScriptProperties().getProperty('CALENDAR_ID'));
  const prefix = v.special ? '[Special request] ' : '[Deposit pending] ';
  const ev = cal.createEvent(prefix + b.customer.givenName + ' ' + (b.customer.familyName || ''),
    v.start, v.end, {
      description: itemSummary_(b) +
        (invoice ? '\nInvoice #' + invoice.invoice_number + '\n' + invoice.public_url
                 : '\nNo invoice yet: it is sent automatically when Sheila accepts in Square.') +
        '\nSquare appointment ' + appt.id +
        (v.notes ? '\nNotes: ' + v.notes : '') +
        '\n' + b.customer.email + (b.customer.phone ? ' / ' + b.customer.phone : ''),
      location: b.event.address || '',
    });
  return ev.getId();
}

function calendarEvent_(r) {
  if (!r.calEventId) return null;
  const cal = CalendarApp.getCalendarById(PropertiesService.getScriptProperties().getProperty('CALENDAR_ID'));
  return cal.getEventById(r.calEventId);
}

function renameCalendarEvent_(r, prefix, extra) {
  try {
    const ev = calendarEvent_(r);
    if (!ev) return;
    ev.setTitle(prefix + r.name);
    ev.setDescription(ev.getDescription().replace(/\nNo invoice yet:[^\n]*/, '') + '\n' + extra);
  } catch (e) { console.error('Calendar rename failed: ' + e); }
}

function deleteCalendarEvent_(r) {
  try { const ev = calendarEvent_(r); if (ev) ev.deleteEvent(); }
  catch (e) { console.error('Calendar delete failed: ' + e); }
}

// ---------- Helpers ----------
function square_(method, path, body) {
  const props = PropertiesService.getScriptProperties();
  const host = props.getProperty('SQUARE_ENV') === 'sandbox'
    ? 'https://connect.squareupsandbox.com' : 'https://connect.squareup.com';
  const res = UrlFetchApp.fetch(host + path, {
    method: method,
    contentType: 'application/json',
    headers: {
      Authorization: 'Bearer ' + props.getProperty('SQUARE_ACCESS_TOKEN'),
      'Square-Version': SQUARE_VERSION,
    },
    payload: body ? JSON.stringify(body) : undefined,
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  const data = JSON.parse(res.getContentText() || '{}');
  if (code >= 300) {
    throw new Error('Square ' + method.toUpperCase() + ' ' + path + ' ' + code + ': ' + JSON.stringify(data.errors || data));
  }
  return data;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// Run from the editor to test without the website (check the Executions log).
// testBooking: Sunday -> appointment + deposit invoice right away.
// testSpecialRequest: weekday -> appointment only; accept it in Square, then run syncBookingRequests.
function testBooking() { runTest_('2026-12-20'); }        // a Sunday
function testSpecialRequest() { runTest_('2026-12-16'); } // a Wednesday (needs Sheila's weekday hours in Square)

function runTest_(date) {
  const fake = {
    postData: { contents: JSON.stringify({
      bookingId: Utilities.getUuid(),
      customer: { givenName: 'Test', familyName: 'Booking', email: 'johnston.stevenwc@gmail.com', phone: '+14804691736' },
      event: { date: date, startTime: '12:00', hours: 3, address: '255 W Alameda St, Tucson, AZ 85701',
               specialRequests: 'TEST from Apps Script. Safe to decline.' },
      items: [
        { key: 'slime', tier: 'Signature', extraChildren: 2 },
        { key: 'jenga' }, { key: 'cornhole' },
        { key: 'table', quantity: 2, extraChairs: 4 },
      ],
    }) },
  };
  console.log(doPost(fake).getContent());
}

// Test the calendar data your form will use.
function testMonthAvailability() {
  const days = monthAvailability_('2026-12', 3);
  days.filter(function (d) { return d.times.length || d.blocked; }).forEach(function (d) {
    console.log(d.date + (d.special ? ' (special)' : '') + (d.blocked ? ' BLOCKED' : '') + ': ' + d.times.join(', '));
  });
}
