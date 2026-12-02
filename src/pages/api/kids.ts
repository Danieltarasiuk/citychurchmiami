// Recibe el registro de niños y lo guarda en Planning Center People.
// Crea (o encuentra) la familia, los adultos, los niños y los campos de Check-Ins.
import type { APIRoute } from 'astro';
import {
  FIELDS, DIAPER, PHOTOS, sameName, findByPhone, householdPeople, createPerson, updatePerson,
  addPhone, addEmail, setField, createHousehold, addToHousehold,
} from '../../lib/pco';

export const prerender = false;

// En las vistas previas devolvemos el detalle del error para poder diagnosticar.
const isPreview = (process.env.VERCEL_ENV ?? 'development') !== 'production';

type Adult = { first: string; last: string; phone?: string; email?: string };
type Child = { first: string; last: string; birthdate: string; medical?: string; diaper?: 'volunteer' | 'parents' | '' };
type Body = {
  lang: 'es' | 'en';
  adults: Adult[];
  children: Child[];
  photos: 'yes' | 'group' | 'no';
  agreeMedical: boolean;
  agreeGuardian: boolean;
  website?: string; // trampa para bots: debe venir vacío
};

const clean = (s: unknown, max = 60) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const digitsOf = (s: string) => {
  let d = s.replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  return d;
};
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const ageOn = (birth: string, on: string) => {
  const [by, bm, bd] = birth.split('-').map(Number);
  const [y, m, d] = on.split('-').map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
};

const json = (status: number, data: object) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

function allowedOrigin(origin: string | null) {
  if (!origin) return true;
  try {
    const h = new URL(origin).hostname;
    return h === 'citychurch.miami' || h.endsWith('.citychurch.miami') || h.endsWith('.vercel.app') || h === 'localhost';
  } catch {
    return false;
  }
}

function validate(b: Body): string | null {
  if (!Array.isArray(b.adults) || b.adults.length < 1 || b.adults.length > 6) return 'adults';
  if (!Array.isArray(b.children) || b.children.length < 1 || b.children.length > 10) return 'children';
  for (const a of b.adults) {
    if (!a.first || !a.last) return 'adult-name';
    if (a.phone && digitsOf(a.phone).length !== 10) return 'phone';
    if (a.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email)) return 'email';
  }
  if (!b.adults[0].phone) return 'phone';
  const t = today();
  for (const c of b.children) {
    if (!c.first || !c.last) return 'child-name';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(c.birthdate) || c.birthdate > t) return 'birthdate';
    const age = ageOn(c.birthdate, t);
    if (age > 17) return 'birthdate';
    if (age < 4 && c.diaper !== 'volunteer' && c.diaper !== 'parents') return 'diaper';
  }
  if (!(b.photos in PHOTOS)) return 'photos';
  if (b.agreeMedical !== true || b.agreeGuardian !== true) return 'agreements';
  return null;
}

export const POST: APIRoute = async ({ request }) => {
  if (!allowedOrigin(request.headers.get('origin'))) return json(403, { ok: false, error: 'origin' });

  let raw: any;
  try {
    raw = await request.json();
  } catch {
    return json(400, { ok: false, error: 'json' });
  }
  if (raw?.website) return json(200, { ok: true }); // bot

  const b: Body = {
    lang: raw.lang === 'en' ? 'en' : 'es',
    adults: (raw.adults ?? []).map((a: any) => ({
      first: clean(a.first), last: clean(a.last), phone: clean(a.phone, 25), email: clean(a.email, 120).toLowerCase(),
    })),
    children: (raw.children ?? []).map((c: any) => ({
      first: clean(c.first), last: clean(c.last), birthdate: clean(c.birthdate, 10),
      medical: clean(c.medical, 400), diaper: c.diaper === 'volunteer' || c.diaper === 'parents' ? c.diaper : '',
    })),
    photos: raw.photos,
    agreeMedical: raw.agreeMedical === true,
    agreeGuardian: raw.agreeGuardian === true,
  };
  const problem = validate(b);
  if (problem) return json(400, { ok: false, error: problem });

  try {
    const primary = b.adults[0];
    const phone = digitsOf(primary.phone!);
    const signed = today();

    // 1. ¿Ya existe esta familia? Buscamos al adulto principal por teléfono y nombre.
    let householdId: string | undefined;
    let members: { id: string; first: string; last: string }[] = [];
    const found = await findByPhone(phone);
    const match = found.people.find(
      (p) => sameName(p.attributes.first_name ?? '', primary.first) && sameName(p.attributes.last_name ?? '', primary.last),
    );
    if (match) {
      householdId = match.relationships?.households?.data?.[0]?.id;
      if (householdId) {
        members = (await householdPeople(householdId)).map((p) => ({
          id: p.id, first: p.attributes.first_name ?? '', last: p.attributes.last_name ?? '',
        }));
      } else {
        members = [{ id: match.id, first: primary.first, last: primary.last }];
      }
    }
    const existing = (first: string, last: string) =>
      members.find((m) => sameName(m.first, first) && sameName(m.last, last))?.id;

    // 2. Adultos
    let emailWarning = '';
    const adultIds: string[] = [];
    const newIds: string[] = [];
    for (const a of b.adults) {
      let id = existing(a.first, a.last);
      if (!id) {
        id = await createPerson({ first_name: a.first, last_name: a.last, child: false });
        if (a.phone) await addPhone(id, digitsOf(a.phone));
        if (a.email) {
          // El correo es opcional: si Planning Center lo rechaza, seguimos con el registro.
          try { await addEmail(id, a.email); } catch (e) { console.error('email skipped', e); emailWarning = String(e); }
        }
        newIds.push(id);
      }
      adultIds.push(id);
    }

    // 3. Niños y sus campos de Check-Ins
    const childIds: string[] = [];
    for (const c of b.children) {
      const attrs: Record<string, unknown> = { birthdate: c.birthdate, child: true };
      if (c.medical) attrs.medical_notes = c.medical;
      let id = existing(c.first, c.last);
      if (id) {
        await updatePerson(id, attrs);
      } else {
        id = await createPerson({ first_name: c.first, last_name: c.last, ...attrs });
        newIds.push(id);
      }
      childIds.push(id);
      if (c.diaper) await setField(id, FIELDS.diaper, DIAPER[c.diaper]);
      await setField(id, FIELDS.photos, PHOTOS[b.photos]);
      await setField(id, FIELDS.agreements, signed);
    }

    // 4. Hogar: así el kiosco encuentra a toda la familia con un solo teléfono.
    if (!householdId) {
      const primaryId = adultIds[0];
      const all = [...new Set([...members.map((m) => m.id), ...adultIds, ...childIds])];
      await createHousehold(`${primary.last} Household`, primaryId, all);
    } else {
      for (const id of newIds) await addToHousehold(householdId, id);
    }

    return json(200, { ok: true, returning: Boolean(match), ...(isPreview && emailWarning ? { emailWarning } : {}) });
  } catch (err) {
    console.error('kids registration failed', err);
    return json(500, { ok: false, error: 'server', ...(isPreview ? { detail: String(err) } : {}) });
  }
};
