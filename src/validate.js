'use strict';

const SUBJECTS = ['Maths', 'Physics', 'Chemistry', 'Computer', 'English'];

class ValidationError extends Error {
  constructor(errors) {
    super('Validation failed');
    this.errors = errors;
  }
}

function isRealDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Validate and normalise a student payload. Throws ValidationError. */
function validateStudent(body) {
  const errors = {};
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};

  const name = typeof input.name === 'string' ? input.name.trim().replace(/\s+/g, ' ') : '';
  if (!name) errors.name = 'Name is required.';
  else if (name.length < 2) errors.name = 'Name must be at least 2 characters.';
  else if (name.length > 80) errors.name = 'Name must be 80 characters or fewer.';
  else if (/^[=+\-@]/.test(name)) errors.name = 'Name cannot start with = + - or @.';

  const date = typeof input.date === 'string' ? input.date.trim() : '';
  if (!date) errors.date = 'Date is required.';
  else if (!isRealDate(date)) errors.date = 'Date must be a valid date (YYYY-MM-DD).';

  let subjects = Array.isArray(input.subjects) ? input.subjects : [];
  subjects = [...new Set(subjects.map((s) => (typeof s === 'string' ? s.trim() : '')))].filter(Boolean);
  if (subjects.length === 0) errors.subjects = 'Select at least one subject.';
  else if (subjects.some((s) => !SUBJECTS.includes(s))) errors.subjects = 'One or more subjects are not valid.';

  if (Object.keys(errors).length) throw new ValidationError(errors);
  return { name, date, subjects };
}

module.exports = { validateStudent, ValidationError, SUBJECTS };