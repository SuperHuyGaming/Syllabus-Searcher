import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Autocomplete, Box, Button, InputAdornment, Link, TextField, Typography } from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import SchoolIcon from '@mui/icons-material/School';
import ListIcon from '@mui/icons-material/ViewList';
import CourseIcon from '@mui/icons-material/Description';
import PersonIcon from '@mui/icons-material/Person';
import { api } from '../api';
import { coursePath, displayCourse, isLiveSchool } from '../lib/courses';
import { countLabel } from '../lib/plural';
import { professorPath } from '../lib/professors';
import { matchSchools, subjectSuggestions } from '../lib/suggest';
import { schoolHome, useSchool } from './School';
import { RADIUS, pillSearchButtonSx, pillSearchSx } from '../theme';

// The text once the user stops typing for a moment, so search doesn't run on every key.
function useDebounced(value, ms = 250) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

const ICONS = { Schools: SchoolIcon, Subjects: ListIcon, Courses: CourseIcon, Professors: PersonIcon };

export const NO_SCHOOLS_TEXT = 'No school matches. More schools are coming.';

export const toSchoolOption = (s) => ({ kind: 'Schools', key: `s:${s.key}`, item: s });

// What each suggestion says: a title, a second line, and a count on the right.
export function describeOption({ kind, item }) {
  if (kind === 'Schools') return { title: item.name, line: item.city || item.short, ...(!isLiveSchool(item.key) && { count: 'Coming soon', has: false }) };
  if (kind === 'Subjects')
    return {
      title: item.name,
      line: `${item.display} · ${countLabel(item.courses, 'course')}`,
      count: item.withSyllabi > 0 ? `${item.withSyllabi} with ${item.withSyllabi === 1 ? 'a syllabus' : 'syllabi'}` : 'no syllabi yet',
      has: item.withSyllabi > 0,
    };
  if (kind === 'Courses')
    return { title: `${item.display} – ${item.title}`, line: 'Course', count: item.hasSyllabi ? 'has syllabi' : 'no syllabi yet', has: item.hasSyllabi };
  return { title: item.name, line: item.courses.map(displayCourse).join(', ') };
}

export function renderSearchOption({ key, ...props }, option) {
  const Icon = ICONS[option.kind];
  const { title, line, count, has } = describeOption(option);
  return (
    <Box component="li" key={key} {...props} sx={{ gap: 1.5, borderBottom: 1, borderColor: 'divider' }}>
      <Icon fontSize="small" color="action" aria-hidden />
      <Box sx={{ minWidth: 0, flexGrow: 1 }}>
        <Typography sx={{ fontWeight: 500, lineHeight: 1.3 }}>{title}</Typography>
        <Typography variant="body2" color="text.secondary" noWrap>
          {line}
        </Typography>
      </Box>
      {count && (
        <Typography
          variant="caption"
          sx={{
            flexShrink: 0,
            fontWeight: 500,
            px: 1,
            py: 0.25,
            borderRadius: `${RADIUS.pill}px`,
            bgcolor: has ? 'surface.soft' : 'action.hover',
            color: has ? 'primary.main' : 'text.secondary',
          }}
        >
          {count}
        </Typography>
      )}
    </Box>
  );
}

const BAND_LINK = { color: 'inherit', textDecorationColor: 'inherit', font: 'inherit', fontWeight: 500, verticalAlign: 'baseline', textAlign: 'left' };

const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);

// True when the focused element accepts typing, so "/" shouldn't hijack it.
function isEditable(el) {
  if (!el || el.nodeType !== 1) return false;
  if (el.isContentEditable || el.closest?.('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]')) return true;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  return el.tagName === 'INPUT' && !NON_TEXT_INPUTS.has((el.type || '').toLowerCase());
}

// Pressing "/" anywhere on the home page focuses the search box unless typing elsewhere.
export function useSlashFocus(inputRef) {
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (isEditable(e.target) || isEditable(document.activeElement)) return;
      e.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inputRef]);
}

// The home page's search, modeled on Rate My Professors: one box that first asks for the
// school, then finds subjects, courses and professors at it. The picked school is a link
// in the heading, so changing it is one click. `onSubject` lists a picked subject's courses.
// `children` sits between the heading and the search box (the hero's lead line).
// `onModeChange` hears 'school' or 'subject', so the page can hide subject details while the school is being changed.
export default function HomeSearch({ departments, onSubject, onModeChange, inputRef: externalRef, focusTrigger = 0, children }) {
  const { school, schools, chosen, setSchool } = useSchool();
  const navigate = useNavigate();
  const [mode, setMode] = useState(chosen ? 'subject' : 'school');
  const [input, setInput] = useState('');
  const internalRef = useRef(null);
  const inputRef = externalRef || internalRef;
  const subjectMode = mode === 'subject' && Boolean(school);
  const typed = input.trim();
  const q = useDebounced(typed);

  const [seenFocus, setSeenFocus] = useState(focusTrigger);
  if (focusTrigger !== seenFocus) {
    setSeenFocus(focusTrigger);
    if (focusTrigger > 0 && school) setMode('subject');
  }
  useEffect(() => {
    if (focusTrigger > 0) inputRef.current?.focus();
  }, [focusTrigger, inputRef]);

  const { data: found, isFetching } = useQuery({
    queryKey: ['find-courses', school?.key, q],
    queryFn: () => api.findCourses(q, school.key),
    enabled: subjectMode && q.length >= 2,
    placeholderData: keepPreviousData,
  });
  const { data: people } = useQuery({
    queryKey: ['professor-names', school?.key],
    queryFn: () => api.professorNames(school.key),
    enabled: subjectMode,
    staleTime: 10 * 60 * 1000,
  });

  const options = subjectMode
    ? subjectSuggestions({
        departments,
        courses: typed.length >= 2 ? found?.courses || [] : [],
        professors: people?.professors || [],
        text: input,
      })
    : matchSchools(schools, input).map(toSchoolOption);

  // Switching between the school and subject search keeps the cursor in the box.
  const switched = useRef(false);
  useEffect(() => {
    if (switched.current) inputRef.current?.focus();
  }, [mode, inputRef]);

  useEffect(() => {
    onModeChange?.(subjectMode ? 'subject' : 'school');
  }, [subjectMode, onModeChange]);

  useSlashFocus(inputRef);
  const switchTo = (next) => {
    switched.current = true;
    setInput('');
    setMode(next);
  };

  const choose = (option) => {
    setInput('');
    if (option.kind === 'Schools') {
      setSchool(option.item.key);
      navigate(schoolHome(option.item.key));
      switchTo('subject');
    } else if (option.kind === 'Subjects') {
      onSubject(option.item);
      inputRef.current?.blur();
    } else if (option.kind === 'Courses') {
      navigate(coursePath(option.item.code));
    } else {
      navigate(professorPath(option.item.slug, school.key));
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (typed && options.length > 0) {
      choose(options[0]);
      return;
    }
    inputRef.current?.focus();
  };

  let noOptions = NO_SCHOOLS_TEXT;
  if (subjectMode) noOptions = typed ? `Nothing at ${school.short} matches. Try a code like CS or a word from the name.` : 'Type a subject, course or professor';

  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography
        variant="h1"
        sx={{
          mb: 2,
          maxWidth: '18ch',
          overflowWrap: 'anywhere',
          '& b': { fontWeight: 'inherit', color: 'primary.main' },
        }}
      >
        {subjectMode ? (
          <>
            Find a <b>syllabus</b> at{' '}
            <Link
              component="button"
              type="button"
              title="Change school"
              onClick={() => switchTo('school')}
              sx={{
                ...BAND_LINK,
                color: 'primary.main',
                textDecorationColor: 'currentColor',
                textDecorationThickness: '0.06em',
              }}
            >
              {school.name}
            </Link>
          </>
        ) : (
          <>
            Enter your <b>school</b> to find a syllabus
          </>
        )}
      </Typography>
      {children}

      <Typography
        component="label"
        htmlFor="home-search"
        variant="body2"
        sx={{
          display: 'block',
          fontWeight: 500,
          color: 'text.secondary',
          mb: 0.75,
        }}
      >
        {subjectMode ? `Subject, course or professor at ${school.short}` : 'Your school'}
      </Typography>
      <Box component="form" role="search" onSubmit={handleSubmit}>
        <Autocomplete
          id="home-search"
          options={options}
          value={null}
          inputValue={input}
          onInputChange={(_, next, reason) => reason !== 'reset' && setInput(next)}
          onChange={(_, option) => option && choose(option)}
          filterOptions={(x) => x}
          groupBy={subjectMode ? (o) => o.kind : undefined}
          getOptionLabel={(o) => describeOption(o).title}
          getOptionKey={(o) => o.key}
          isOptionEqualToValue={(a, b) => a.key === b.key}
          autoHighlight
          forcePopupIcon={false}
          loading={subjectMode && typed.length >= 2 && isFetching && !options.length}
          noOptionsText={noOptions}
          renderOption={renderSearchOption}
          renderInput={(params) => (
            <TextField
              {...params}
              inputRef={inputRef}
              autoFocus
              placeholder={subjectMode ? 'Subject, course or professor, e.g. CS 310' : 'Your school'}
              slotProps={{
                ...params.slotProps,
                input: {
                  ...(params.slotProps?.input ?? params.InputProps),
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchIcon sx={{ color: 'text.secondary' }} />
                    </InputAdornment>
                  ),
                  endAdornment: (
                    <>
                      {(params.slotProps?.input ?? params.InputProps)?.endAdornment}
                      <InputAdornment position="end">
                        <Button type="submit" variant="contained" sx={pillSearchButtonSx}>
                          Search
                        </Button>
                      </InputAdornment>
                    </>
                  ),
                },
                htmlInput: {
                  ...(params.slotProps?.htmlInput ?? params.inputProps),
                  'aria-label': subjectMode ? `Subject, course or professor at ${school.short}` : 'Your school',
                },
              }}
              sx={pillSearchSx}
            />
          )}
          sx={{ width: '100%' }}
        />
      </Box>

      <Typography variant="body2" color="text.secondary" sx={{ mt: 1.25 }}>
        {subjectMode ? (
          <Link component="button" type="button" onClick={() => switchTo('school')} sx={{ ...BAND_LINK, fontWeight: 400, color: 'primary.main' }}>
            I want a different school
          </Link>
        ) : (
          chosen && school && (
            <Link component="button" type="button" onClick={() => switchTo('subject')} sx={{ ...BAND_LINK, fontWeight: 400, color: 'primary.main' }}>
              Back to {school.name}
            </Link>
          )
        )}
      </Typography>
    </Box>
  );
}
