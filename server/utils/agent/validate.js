/* validate.js — validation minimaliste des paramètres d'outils (sous-ensemble de JSON Schema
   suffisant pour le tool-calling : type, required, properties, items, enum, minimum/maximum,
   minItems/maxItems). additionalProperties:false implicite : les clés inconnues sont retirées
   (jamais de concaténation dans le SQL derrière, tout est bindé de toute façon). */

/**
 * @param {object} schema JSON schema de l'outil
 * @param {any} params paramètres reçus du LLM
 * @returns {{ok:true, value:any} | {ok:false, errors:string[]}}
 */
export function validateParams(schema, params) {
  const errors = [];
  const value = check(schema, params, '$', errors);
  return errors.length ? { ok: false, errors } : { ok: true, value };
}

function check(schema, v, path, errors) {
  if (!schema || typeof schema !== 'object') return v;
  if (schema.enum && !schema.enum.includes(v)) {
    errors.push(`${path} doit être parmi ${schema.enum.join('|')}`);
    return v;
  }
  switch (schema.type) {
    case 'string':
      if (typeof v !== 'string') { errors.push(`${path} doit être une chaîne`); return v; }
      if (schema.maxLength && v.length > schema.maxLength) errors.push(`${path} trop long (max ${schema.maxLength})`);
      return v;
    case 'integer': {
      const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
      if (typeof n !== 'number' || !Number.isInteger(n)) { errors.push(`${path} doit être un entier`); return v; }
      if (schema.minimum != null && n < schema.minimum) errors.push(`${path} < ${schema.minimum}`);
      if (schema.maximum != null && n > schema.maximum) errors.push(`${path} > ${schema.maximum}`);
      return n;
    }
    case 'number': {
      const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
      if (typeof n !== 'number' || !Number.isFinite(n)) { errors.push(`${path} doit être un nombre`); return v; }
      if (schema.minimum != null && n < schema.minimum) errors.push(`${path} < ${schema.minimum}`);
      if (schema.maximum != null && n > schema.maximum) errors.push(`${path} > ${schema.maximum}`);
      return n;
    }
    case 'boolean':
      if (typeof v !== 'boolean') { errors.push(`${path} doit être un booléen`); return v; }
      return v;
    case 'array': {
      if (!Array.isArray(v)) { errors.push(`${path} doit être un tableau`); return v; }
      if (schema.minItems != null && v.length < schema.minItems) errors.push(`${path} : min ${schema.minItems} élément(s)`);
      if (schema.maxItems != null && v.length > schema.maxItems) errors.push(`${path} : max ${schema.maxItems} éléments`);
      return v.map((x, i) => check(schema.items || {}, x, `${path}[${i}]`, errors));
    }
    case 'object': {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) { errors.push(`${path} doit être un objet`); return v; }
      const out = {};
      const props = schema.properties || {};
      for (const k of Object.keys(v)) {
        if (!(k in props)) continue; // clé inconnue ignorée (jamais transmise au handler)
        out[k] = check(props[k], v[k], `${path}.${k}`, errors);
      }
      for (const k of schema.required || []) {
        if (!(k in out)) errors.push(`${path}.${k} requis`);
      }
      return out;
    }
    default:
      return v;
  }
}
