export interface ParsedCsvCertificateRow {
  rowNumber: number; // 1-based data row number (excluding header)
  studentName: string;
  firstName: string;
  lastName: string;
  collegeName: string;
  yearOfStudy: string;
  academicCourse: string;
  collegeRollNumber: string;
  registrationNumber: string; // Internship ID -> stored in enrollmentNumber
  internshipTitle: string; // stored in role
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  email: string;
  dateOfBirth: string; // YYYY-MM-DD
  courseCode?: string;
  grade: string;
  issueDate: string; // YYYY-MM-DD
  errors: string[];
  warnings: string[];
}

export const CSV_TEMPLATE_HEADERS = [
  'student_name',
  'college_name',
  'year_of_study',
  'course',
  'college_roll_number',
  'registration_number',
  'internship_title',
  'start_date',
  'end_date',
  'email',
  'date_of_birth',
  'course_code',
  'grade',
] as const;

export const SAMPLE_CERTIFICATE_CSV = [
  CSV_TEMPLATE_HEADERS.join(','),
  `"Rahul Sharma","National Institute of Technology, Patna","3rd Year","B.Tech in Computer Science & Engineering","2306045","HF-2026-INT-101","Full Stack Web Development Intern","2026-01-15","2026-03-18","rahul.sharma@example.com","2003-04-15","WEB-DEV","Distinction (Grade A+)"`,
  `"Priya Patel","Indian Institute of Technology, Patna","2nd Year","B.Tech in Artificial Intelligence & Data Science","2401AI18","HF-2026-INT-102","AI & Digital Systems Intern","2026-01-15","2026-03-12","priya.patel@example.com","2004-08-22","DL-AI","Excellence (Grade A)"`,
  `"Amit Verma","Birla Institute of Technology, Mesra","4th Year","B.Tech in Information Technology","BTECH/10214/22","HF-2026-INT-103","Data Science & Rural Analytics Intern","2026-02-01","2026-04-01","","","PY-DS","Completed with Honors"`,
].join('\r\n');

export function downloadSampleCertificateCsv(): void {
  const blob = new Blob([SAMPLE_CERTIFICATE_CSV], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'HAIFOS_Certificate_Import_Template.csv';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * RFC-4180 compliant CSV parser handling BOM, quoted fields, escaped quotes, CRLF/LF.
 */
function parseCsvMatrix(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell.trim());
      if (row.some(v => v.length > 0)) rows.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell.trim());
      if (row.some(v => v.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell.trim());
  if (row.some(v => v.length > 0)) rows.push(row);

  return rows;
}

function normalizeHeader(header: string): string {
  return header
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

const HEADER_ALIASES: Record<string, string> = {
  student_name: 'student_name',
  full_name: 'student_name',
  name: 'student_name',
  intern_name: 'student_name',
  first_name: 'first_name',
  last_name: 'last_name',
  college_name: 'college_name',
  college: 'college_name',
  university: 'college_name',
  institution: 'college_name',
  college_university: 'college_name',
  year_of_study: 'year_of_study',
  year: 'year_of_study',
  study_year: 'year_of_study',
  course: 'course',
  academic_course: 'course',
  degree: 'course',
  stream: 'course',
  branch: 'course',
  college_course: 'course',
  college_roll_number: 'college_roll_number',
  college_roll_no: 'college_roll_number',
  roll_number: 'college_roll_number',
  roll_no: 'college_roll_number',
  roll: 'college_roll_number',
  registration_number: 'registration_number',
  registration_no: 'registration_number',
  reg_no: 'registration_number',
  reg_number: 'registration_number',
  internship_id: 'registration_number',
  intern_id: 'registration_number',
  enrollment_number: 'registration_number',
  enrollment_no: 'registration_number',
  internship_title: 'internship_title',
  title: 'internship_title',
  role: 'internship_title',
  internship_role: 'internship_title',
  start_date: 'start_date',
  start: 'start_date',
  from_date: 'start_date',
  end_date: 'end_date',
  end: 'end_date',
  to_date: 'end_date',
  completion_date: 'end_date',
  email: 'email',
  student_email: 'email',
  date_of_birth: 'date_of_birth',
  dob: 'date_of_birth',
  course_code: 'course_code',
  program_code: 'course_code',
  grade: 'grade',
  performance: 'grade',
  issue_date: 'issue_date',
};

/**
 * Normalizes YYYY-MM-DD, DD-MM-YYYY, or DD/MM/YYYY into YYYY-MM-DD.
 * Returns null if the string cannot be parsed as a valid date.
 */
export function normalizeCsvDate(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;

  // YYYY-MM-DD or YYYY/MM/DD
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (isValidCalendarDate(year, month, day)) {
      return `${year}-${pad2(month)}-${pad2(day)}`;
    }
    return null;
  }

  // DD-MM-YYYY or DD/MM/YYYY
  m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s);
  if (m) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    const year = Number(m[3]);
    if (isValidCalendarDate(year, month, day)) {
      return `${year}-${pad2(month)}-${pad2(day)}`;
    }
    return null;
  }

  // Fallback for strings like "15 Jan 2026"
  const parsed = new Date(s);
  if (!isNaN(parsed.getTime())) {
    return `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}-${pad2(parsed.getDate())}`;
  }

  return null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2100) return false;
  const d = new Date(year, month - 1, day);
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day;
}

function splitFullName(fullName: string): { firstName: string; lastName: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: '', lastName: '' };
  if (parts.length === 1) return { firstName: parts[0], lastName: '-' };
  return {
    firstName: parts[0],
    lastName: parts.slice(1).join(' '),
  };
}

export function parseCertificatesCsv(rawText: string): {
  rows: ParsedCsvCertificateRow[];
  detectedColumns: string[];
  globalError?: string;
} {
  const matrix = parseCsvMatrix(rawText);
  if (matrix.length === 0) {
    return {
      rows: [],
      detectedColumns: [],
      globalError: 'The uploaded CSV file is empty.',
    };
  }

  const rawHeaders = matrix[0];
  const canonicalHeaders = rawHeaders.map(h => {
    const norm = normalizeHeader(h);
    return HEADER_ALIASES[norm] || norm;
  });

  if (matrix.length < 2) {
    return {
      rows: [],
      detectedColumns: canonicalHeaders,
      globalError: 'The CSV file contains headers only — please add at least one student row.',
    };
  }

  const today = new Date().toISOString().split('T')[0];
  const parsedRows: ParsedCsvCertificateRow[] = [];

  for (let i = 1; i < matrix.length; i++) {
    const values = matrix[i];
    const get = (key: string) => {
      const idx = canonicalHeaders.indexOf(key);
      return idx >= 0 ? (values[idx] || '').trim() : '';
    };

    const errors: string[] = [];
    const warnings: string[] = [];

    const combinedName =
      get('student_name') || [get('first_name'), get('last_name')].filter(Boolean).join(' ').trim();
    const { firstName, lastName } = splitFullName(combinedName);
    if (!combinedName) errors.push('Missing student_name');

    const collegeName = get('college_name');
    if (!collegeName) errors.push('Missing college_name');

    const yearOfStudy = get('year_of_study');
    if (!yearOfStudy) errors.push('Missing year_of_study');

    const academicCourse = get('course');
    if (!academicCourse) errors.push('Missing course');

    const collegeRollNumber = get('college_roll_number');
    if (!collegeRollNumber) errors.push('Missing college_roll_number');

    const registrationNumber = get('registration_number');
    if (!registrationNumber) errors.push('Missing registration_number');

    const internshipTitle = get('internship_title');
    if (!internshipTitle) errors.push('Missing internship_title');

    const rawStart = get('start_date');
    const startDate = normalizeCsvDate(rawStart) || '';
    if (!rawStart) {
      errors.push('Missing start_date');
    } else if (!startDate) {
      errors.push(`Invalid start_date "${rawStart}" (use YYYY-MM-DD)`);
    }

    const rawEnd = get('end_date');
    const endDate = normalizeCsvDate(rawEnd) || '';
    if (!rawEnd) {
      errors.push('Missing end_date');
    } else if (!endDate) {
      errors.push(`Invalid end_date "${rawEnd}" (use YYYY-MM-DD)`);
    }

    let email = get('email');
    if (!email) {
      const safeSlug = (registrationNumber || `row-${i}`).toLowerCase().replace(/[^a-z0-9]+/g, '-');
      email = `${safeSlug}@haifos.org`;
      warnings.push('No email provided; placeholder used');
    }

    const rawDob = get('date_of_birth');
    let dateOfBirth = normalizeCsvDate(rawDob) || '';
    if (!rawDob) {
      dateOfBirth = '2000-01-01';
      warnings.push('No DOB provided; default 2000-01-01 used');
    } else if (!dateOfBirth) {
      dateOfBirth = '2000-01-01';
      warnings.push(`Invalid DOB "${rawDob}"; default 2000-01-01 used`);
    }

    const rawIssue = get('issue_date');
    const issueDate = (rawIssue ? normalizeCsvDate(rawIssue) : null) || today;

    parsedRows.push({
      rowNumber: i,
      studentName: combinedName,
      firstName,
      lastName,
      collegeName,
      yearOfStudy,
      academicCourse,
      collegeRollNumber,
      registrationNumber,
      internshipTitle,
      startDate,
      endDate,
      email,
      dateOfBirth,
      courseCode: get('course_code') || undefined,
      grade: get('grade') || 'Distinction (Grade A+)',
      issueDate,
      errors,
      warnings,
    });
  }

  return {
    rows: parsedRows,
    detectedColumns: canonicalHeaders,
  };
}
