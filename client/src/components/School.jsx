import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { MenuItem, TextField } from '@mui/material';
import { api } from '../api';
import { DEFAULT_SCHOOL, schoolOf } from '../lib/courses';

const STORAGE_KEY = 'school';
const GMU = { key: DEFAULT_SCHOOL, name: 'George Mason University', short: 'GMU' };

// Browser storage can be missing or blocked (private windows); the site works without it.
function remembered() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function remember(key) {
  try {
    localStorage.setItem(STORAGE_KEY, key);
  } catch {
    // Not saved; the school is still picked for this visit.
  }
}

function decodeSafe(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const SchoolContext = createContext(null);

// The school being browsed, read from the address when it says: a course page's code
// names its school ("/courses/unc:COMP110"), other pages may carry "?school=unc" (shared
// links). Otherwise it's the school this browser picked last, or null until one is chosen.
// `chosen` says whether the visitor named a valid school (picked it, or followed a link with it);
// until then no school is assumed and the home page asks for the school first.
export function SchoolProvider({ children }) {
  const [params] = useSearchParams();
  const { pathname } = useLocation();
  const course = pathname.match(/^\/courses\/([^/]+)/);
  const searched = pathname === '/search' && params.get('course');
  // Links to a department, a professor or a topic name the school unless it is GMU (professorPath).
  const unnamed = (pathname === '/' && params.get('dept')) || /^\/(professors|topics)\/./.test(pathname) ? DEFAULT_SCHOOL : null;
  const fromAddress = course
    ? schoolOf(decodeSafe(course[1]))
    : params.get('school')?.toLowerCase() || (searched ? schoolOf(searched) : unnamed);

  const [picked, setPicked] = useState(() => fromAddress || remembered() || null);
  // Following a link to another school makes it the one picked, for the pages after it.
  const [seen, setSeen] = useState(fromAddress);
  if (fromAddress !== seen) {
    setSeen(fromAddress);
    if (fromAddress) setPicked(fromAddress);
  }
  // Google and shared links open the professors page without a school too.
  const key = fromAddress || picked || (pathname === '/professors' ? DEFAULT_SCHOOL : null);

  const { data } = useQuery({ queryKey: ['schools'], queryFn: api.schools, staleTime: 60 * 60 * 1000 });
  const schools = useMemo(() => (data?.schools?.length ? data.schools : [GMU]), [data]);
  // Until the list loads, the key alone is enough to fetch with. After that, an unknown
  // key (or no key at all) leaves school null and chosen false instead of silently defaulting to GMU.
  const matched = key ? schools.find((s) => s.key === key) : null;
  const school = useMemo(() => {
    if (!key) return null;
    if (matched) return matched;
    return data ? null : { ...GMU, key, short: key.toUpperCase(), name: key };
  }, [key, matched, data]);
  const chosen = Boolean(school);

  useEffect(() => {
    if (chosen && data && matched) remember(matched.key);
  }, [chosen, data, matched]);

  const value = useMemo(() => {
    const setSchool = (next) => {
      setPicked(next);
      remember(next);
    };
    return { school, schools, chosen, setSchool };
  }, [school, schools, chosen]);
  return <SchoolContext.Provider value={value}>{children}</SchoolContext.Provider>;
}

export function useSchool() {
  return useContext(SchoolContext);
}

// The address of a school's home page ("/?school=gmu"). Plain "/" is the landing that asks
// for the school, like Rate My Professors' front page.
export const schoolHome = (key) => (key ? `/?school=${key}` : '/');

const HEADER_PICKER_SX = {
  flexShrink: 0,
  '& .MuiInputBase-root': {
    fontWeight: 500,
    bgcolor: 'background.default',
    minHeight: { xs: 36, sm: 38 },
    fontSize: { xs: '0.8rem', sm: '0.875rem' },
  },
  '& .MuiSelect-select': { py: { xs: 0.5, sm: 0.75 }, pl: { xs: 1, sm: 1.5 }, pr: { xs: '26px !important', sm: '32px !important' } },
  '& .MuiOutlinedInput-notchedOutline': { borderColor: 'divider' },
  '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: 'surface.lineStrong' },
  '& .Mui-focused .MuiOutlinedInput-notchedOutline': { borderColor: 'primary.main' },
  '& .MuiSvgIcon-root': { color: 'text.secondary' },
};

// School selector: compact "Choose school" dropdown in the header (navigates home on pick),
// or a labeled form field when `label` is passed (stays on the current page via `onPick`).
export function SchoolPicker({ label, required = false, onPick } = {}) {
  const { school, schools, chosen, setSchool } = useSchool();
  const navigate = useNavigate();
  const header = !label;
  if (header && schools.length < 2) return null;
  const value = chosen && school ? school.key : '';
  return (
    <TextField
      select
      label={label}
      required={required}
      size={header ? 'small' : 'medium'}
      value={value}
      onChange={(e) => {
        const next = e.target.value;
        if (!next) return;
        setSchool(next);
        if (onPick) onPick(next);
        else navigate(schoolHome(next));
      }}
      slotProps={
        header
          ? {
              htmlInput: { 'aria-label': 'School' },
              select: {
                displayEmpty: true,
                renderValue: (selected) => {
                  if (!selected) return 'Choose school';
                  return schools.find((s) => s.key === selected)?.short || selected;
                },
              },
            }
          : undefined
      }
      sx={
        header
          ? {
              ...HEADER_PICKER_SX,
              '& .MuiInputBase-root': {
                ...HEADER_PICKER_SX['& .MuiInputBase-root'],
                color: value ? 'text.primary' : 'text.secondary',
              },
            }
          : undefined
      }
    >
      {header && (
        <MenuItem value="" disabled sx={{ display: 'none' }}>
          Choose school
        </MenuItem>
      )}
      {schools.map((s) => (
        <MenuItem key={s.key} value={s.key}>
          {header ? s.short : s.name}
        </MenuItem>
      ))}
    </TextField>
  );
}
