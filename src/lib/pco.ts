// Conexión con Planning Center People (solo en el servidor).
// Necesita dos variables en Vercel: PCO_APP_ID y PCO_SECRET (un "Personal Access Token"
// creado en https://api.planningcenteronline.com/oauth/applications).

const API = 'https://api.planningcenteronline.com/people/v2';

// Campos personalizados de la pestaña "CityChurch Kids"
export const FIELDS = {
  diaper: '1094154', // Diaper / Pañal
  photos: '1154823', // Fotos / Photos
  agreements: '1154824', // Acuerdos firmados / Agreements signed (fecha)
};
export const DIAPER = { volunteer: 'Volunteer / Voluntario', parents: 'Parents / Padres' };
export const PHOTOS = { yes: 'Sí / Yes', group: 'Solo en grupo / Group only', no: 'NO FOTOS / NO PHOTOS' };

type Json = Record<string, any>;

function auth() {
  const id = import.meta.env.PCO_APP_ID ?? process.env.PCO_APP_ID;
  const secret = import.meta.env.PCO_SECRET ?? process.env.PCO_SECRET;
  if (!id || !secret) throw new Error('Missing PCO_APP_ID / PCO_SECRET');
  return 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64');
}

export async function pco(path: string, method = 'GET', body?: Json): Promise<Json> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(path.startsWith('http') ? path : API + path, {
      method,
      headers: { Authorization: auth(), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429) {
      const wait = Number(res.headers.get('Retry-After') ?? '2');
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    const text = await res.text();
    if (!res.ok) throw new Error(`PCO ${method} ${path} → ${res.status}: ${text.slice(0, 400)}`);
    return text ? JSON.parse(text) : {};
  }
  throw new Error(`PCO ${method} ${path} → rate limited`);
}

const norm = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
export const sameName = (a: string, b: string) => norm(a) === norm(b);

export async function findByPhone(digits: string) {
  const r = await pco(`/people?where[search_name_or_email_or_phone_number]=${encodeURIComponent(digits)}&include=households&per_page=25`);
  return { people: (r.data ?? []) as Json[], included: (r.included ?? []) as Json[] };
}

export async function householdPeople(householdId: string) {
  const r = await pco(`/households/${householdId}?include=people`);
  return ((r.included ?? []) as Json[]).filter((x) => x.type === 'Person');
}

export async function createPerson(attrs: Json) {
  const r = await pco('/people', 'POST', { data: { type: 'Person', attributes: attrs } });
  return r.data.id as string;
}

export async function updatePerson(id: string, attrs: Json) {
  await pco(`/people/${id}`, 'PATCH', { data: { type: 'Person', id, attributes: attrs } });
}

export async function addPhone(personId: string, number: string) {
  await pco(`/people/${personId}/phone_numbers`, 'POST', {
    data: { type: 'PhoneNumber', attributes: { number, location: 'Mobile', primary: true } },
  });
}

export async function addEmail(personId: string, address: string) {
  await pco(`/people/${personId}/emails`, 'POST', {
    data: { type: 'Email', attributes: { address, location: 'Home', primary: true } },
  });
}

// Crea o actualiza el valor de un campo personalizado.
export async function setField(personId: string, fieldId: string, value: string) {
  const r = await pco(`/people/${personId}/field_data?where[field_definition_id]=${fieldId}`);
  const existing = (r.data ?? [])[0];
  if (existing) {
    await pco(`/field_data/${existing.id}`, 'PATCH', { data: { type: 'FieldDatum', id: existing.id, attributes: { value } } });
  } else {
    await pco(`/people/${personId}/field_data`, 'POST', {
      data: {
        type: 'FieldDatum',
        attributes: { value },
        relationships: { field_definition: { data: { type: 'FieldDefinition', id: fieldId } } },
      },
    });
  }
}

export async function createHousehold(name: string, primaryId: string, memberIds: string[]) {
  const r = await pco('/households', 'POST', {
    data: {
      type: 'Household',
      attributes: { name },
      relationships: {
        primary_contact: { data: { type: 'Person', id: primaryId } },
        people: { data: memberIds.map((id) => ({ type: 'Person', id })) },
      },
    },
  });
  return r.data.id as string;
}

export async function addToHousehold(householdId: string, personId: string) {
  await pco(`/households/${householdId}/household_memberships`, 'POST', {
    data: {
      type: 'HouseholdMembership',
      attributes: {},
      relationships: { person: { data: { type: 'Person', id: personId } } },
    },
  });
}
