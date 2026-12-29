// A1 Customs PA — single source of truth for the checkout: services, prices,
// deposit and scheduling rules. Shared by the booking page (browser) and the
// server functions, so what a customer is offered is what the server accepts.

export const TIMEZONE = 'America/New_York';

export const BUSINESS = {
  name: 'A1 Customs PA',
  phone: '(732) 812-1285',
  tel: '+17328121285',
  address: '739 E Congress St, Allentown, PA 18109',
};

// The two shops. ONE crew covers both, so they share one schedule (3 cars per
// time slot in total), and the crew is at one shop per day: the first shop
// booking of a day decides which shop that day belongs to. Mobile installs
// take a spot but don't tie the day to a shop.
export const SHOPS = {
  allentown: { id: 'allentown', name: 'Allentown, PA', address: '739 E Congress St, Allentown, PA 18109', choice: 'At the shop - Allentown' },
  yonkers: { id: 'yonkers', name: 'Yonkers, NY', address: '137 Willow St, Yonkers, NY', choice: 'At the shop - Yonkers' },
};
// 'allentown' | 'yonkers' | null (mobile install)
export const shopFor = (installLocation) => Object.values(SHOPS).find((s) => s.choice === installLocation)?.id || null;

// Charged on the site at checkout; counts toward the final price.
export const DEPOSIT = { dollars: 100, cents: 10000, currency: 'USD' };

// Scheduling rules
//   leadDays     earliest online booking is this many days out (sooner = call)
//   windowDays   how far ahead the calendar goes
//   times        drop-off times (time slots) a customer can pick
//   slotCapacity how many cars the shop takes in the same time slot
//                A full-day job takes every slot and starts at the first time.
//   dayUnits     how many regular jobs fit in one day (= times x slotCapacity)
//   closedWeekdays  0 = Sunday … 6 = Saturday
//   closedDates  ['2027-01-01', …] one-off days off (or block them on the schedule page)
const TIMES = ['9:00 AM', '10:00 AM', '11:00 AM', '12:00 PM', '1:00 PM', '2:00 PM', '3:00 PM'];
const SLOT_CAPACITY = 3;
export const BOOKING = {
  leadDays: 3,
  windowDays: 60,
  times: TIMES,
  slotCapacity: SLOT_CAPACITY,
  dayUnits: TIMES.length * SLOT_CAPACITY,
  closedWeekdays: [],
  closedDates: [],
};
const FULL_DAY = BOOKING.dayUnits; // a job that takes the whole day

// units = how much of the day the job takes (FULL_DAY blocks the day).
// Only a large SUV (Escalade, Suburban, Tahoe…) getting the full package is a
// whole-day job; every other job takes one spot in a time slot.
export const SERVICES = {
  ambient: {
    id: 'ambient', name: 'Ambient Lighting', hours: 3,
    vehicles: [
      { v: 'American Car', sub: 'Ford, Chevy, Dodge…', price: '$400', units: 1 },
      { v: 'Foreign Car', sub: 'Mercedes, BMW, Lexus…', price: '$450', units: 1 },
      { v: 'Electric Car', sub: 'Tesla, Rivian…', price: '$550', units: 1 },
    ],
  },
  starlight: {
    id: 'starlight', name: 'Starlight Roof',
    vehicles: [
      { v: 'Sedan', sub: 'Any make', price: '$750', units: 1 },
      { v: 'SUV', sub: 'Standard size', price: '$825', units: 1 },
      { v: 'Large SUV', sub: 'Escalade · Suburban · Denali', price: '$1,150', units: 1 },
    ],
  },
  package: {
    id: 'package', name: 'Package (Ambient + Starlight)', hours: 4,
    vehicles: [
      { v: 'Sedan', sub: 'Ambient + starlight', price: '$1,050', units: 1 },
      // limit: only one SUV getting the full package per time slot
      { v: 'SUV', sub: 'Ambient + starlight', price: '$1,250', units: 1, limit: 'suv-package' },
      // the only whole-day job: a large SUV getting the full package
      { v: 'Large SUV', sub: 'Escalade · Suburban · Tahoe · Denali · full-day install', price: '$1,500', units: FULL_DAY },
    ],
  },
  upholstery: {
    id: 'upholstery', name: 'Upholstery',
    vehicles: [
      { v: 'Sedan', sub: '', range: '$400 – $1,000+', units: 1 },
      { v: 'SUV', sub: '', range: '$400 – $1,000+', units: 1 },
      { v: 'Large SUV', sub: '', range: '$400 – $1,000+', units: 1 },
    ],
  },
  unsure: {
    id: 'unsure', name: 'Not sure yet',
    vehicles: [
      { v: 'Sedan', sub: '', units: 1 },
      { v: 'SUV', sub: '', units: 1 },
      { v: 'Large SUV', sub: '', units: 1 },
    ],
  },
};

export const FOUND_US = ['Instagram', 'Facebook', 'Google', 'TikTok', 'Other'];
export const INSTALL_LOCATIONS = [SHOPS.allentown.choice, SHOPS.yonkers.choice, 'Mobile - come to me'];
