import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Autocomplete, Box, Button, InputAdornment, Link, ListSubheader, TextField, Typography } from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import SchoolIcon from '@mui/icons-material/School';
import ListIcon from '@mui/icons-material/ViewList';
import CourseIcon from '@mui/icons-material/Description';
import PersonIcon from '@mui/icons-material/Person';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { api } from '../api';
import { coursePath, deptOf, displayCourse, isLiveSchool, normalizeCourse, withoutSchool } from '../lib/courses';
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

const ICONS = { Schools: SchoolIcon, Subjects: ListIcon, Courses: CourseIcon, Professors: PersonIcon, Missing: InfoOutlinedIcon };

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
  if (kind === 'Missing')
    return {
      title: `${item.display} isn't in ${item.schoolShort}'s catalog`,
      line: item.hasSubject ? `Check the number, or open ${item.dept} to see every course.` : 'Check the department and number.',
    };
  return { title: item.name, line: item.courses.map(displayCourse).join(', ') };
}

export function renderSearchOption({ key, ...props }, option) {
  const Icon = ICONS[option.kind];
  const { title, line, count, has } = describeOption(option);
  const isMissing = option.kind === 'Missing';
  const itemProps = isMissing ? { ...props, onClick: undefined, onMouseMove: undefined, onTouchStart: undefined } : props;
  return (
    <Box
      component="li"
      key={key}
      {...itemProps}
      onMouseDown={isMissing ? (e) => e.preventDefault() : itemProps.onMouseDown}
      sx={{
        gap: 1.5,
        borderBottom: 1,
        borderColor: 'divider',
        ...(isMissing && { '&[aria-disabled="true"]': { opacity: 1 }, cursor: 'default' }),
      }}
    >
      <Icon fontSize="small" color="action" aria-hidden />
      <Box sx={{ minWidth: 0, flexGrow: 1 }}>
        <Typography sx={{ fontWeight: 500, lineHeight: 1.3 }}>{title}</Typography>
        <Typography variant="body2" color="text.secondary" noWrap={!isMissing}>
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
export default function HomeSearch({ departments, onSubject, onModeChange, inputRef: externalRef, focusTrigger = 0, compact = false, children }) {
  const { school, schools, chosen, setSchool } = useSchool();
  const navigate = useNavigate();
  const [mode, setMode] = useState(chosen ? 'subject' : 'school');
  const [input, setInput] = useState('');
  const [open, setOpen] = useState(false);
  const internalRef = useRef(null);
  const inputRef = externalRef || internalRef;
  const manualHighlightRef = useRef(null);
  const programmaticHighlightRef = useRef(false);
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

  const {
    data: found,
    isFetching,
    isPlaceholderData,
    isError,
  } = useQuery({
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

  const typedCourseCode = subjectMode && !typed.includes(':') ? normalizeCourse(typed, school.key) : null;
  const courseSearchDone =
    subjectMode && typed.length >= 2 && q === typed && !isFetching && !isPlaceholderData && !isError && Boolean(found);

  const baseOptions = subjectMode
    ? subjectSuggestions({
        departments,
        courses: typed.length >= 2 ? found?.courses || [] : [],
        professors: people?.professors || [],
        text: input,
      })
    : matchSchools(schools, input).map(toSchoolOption);

  const exactOption = typedCourseCode
    ? baseOptions.find(
        (o) => o.kind === 'Courses' && withoutSchool(o.item.code).toUpperCase() === withoutSchool(typedCourseCode).toUpperCase()
      ) || null
    : null;
  const missingCourse = Boolean(typedCourseCode) && courseSearchDone && !exactOption;
  const missingDept = typedCourseCode ? withoutSchool(deptOf(typedCourseCode)) : null;

  const options = missingCourse
    ? [
        {
          kind: 'Missing',
          key: `missing:${typedCourseCode}`,
          item: {
            display: displayCourse(typedCourseCode),
            dept: missingDept,
            schoolShort: school.short,
            hasSubject: baseOptions.some((o) => o.kind === 'Subjects' && o.item.display === missingDept),
          },
        },
        ...baseOptions,
      ]
    : baseOptions;

  // Move MUI's highlight to the exact course once async results arrive, unless the user
  // already navigated to another option with the keyboard or pointer.
  const exactKey = exactOption?.key || null;
  useEffect(() => {
    if (!open || !exactKey || manualHighlightRef.current || !inputRef.current) return;
    programmaticHighlightRef.current = true;
    inputRef.current.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    programmaticHighlightRef.current = false;
  }, [open, exactKey, inputRef]);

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
    manualHighlightRef.current = null;
    setOpen(false);
    setInput('');
    setMode(next);
  };

  const choose = (option) => {
    if (!option || option.kind === 'Missing') return;
    manualHighlightRef.current = null;
    setOpen(false);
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

  const handleKeyDown = (e) => {
    if (e.key !== 'Enter' || !subjectMode || e.isComposing || e.which === 229) return;
    if (exactOption && (!manualHighlightRef.current || manualHighlightRef.current === exactOption.key)) {
      e.defaultMuiPrevented = true;
      e.preventDefault();
      choose(exactOption);
      return;
    }
    if (missingCourse && !manualHighlightRef.current) {
      e.defaultMuiPrevented = true;
      e.preventDefault();
      setOpen(true);
      return;
    }
    if (typedCourseCode && !courseSearchDone && !manualHighlightRef.current) {
      e.defaultMuiPrevented = true;
      e.preventDefault();
      setOpen(true);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (missingCourse || (typedCourseCode && !courseSearchDone)) {
      setOpen(true);
      inputRef.current?.focus();
      return;
    }
    if (typed && exactOption) {
      choose(exactOption);
      return;
    }
    if (typed && options.length > 0) {
      choose(options[0]);
      return;
    }
    inputRef.current?.focus();
  };

  let noOptions = NO_SCHOOLS_TEXT;
  if (subjectMode) noOptions = typed ? `Nothing at ${school.short} matches. Try a code like CS or a word from the name.` : 'Type a subject, course or professor';

  const compactSubject = compact && subjectMode;

  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography
        variant="h1"
        sx={{
          mb: { xs: compactSubject ? 1 : 1.5, sm: 2 },
          maxWidth: { xs: 'none', sm: '18ch' },
          fontSize: { xs: compactSubject ? '0.975rem' : '1.75rem', sm: 'clamp(2.2rem, 3.4vw, 3.75rem)' },
          lineHeight: { xs: compactSubject ? 1.25 : 1.12, sm: 1.07 },
          whiteSpace: { xs: compactSubject ? 'nowrap' : 'normal', sm: 'normal' },
          overflow: { xs: compactSubject ? 'hidden' : 'visible', sm: 'visible' },
          textOverflow: { xs: compactSubject ? 'ellipsis' : 'clip', sm: 'clip' },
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
          mb: { xs: compactSubject ? 0.5 : 0.75, sm: 0.75 },
        }}
      >
        {subjectMode ? `Subject, course or professor at ${school.short}` : 'Your school'}
      </Typography>
      <Box component="form" role="search" onSubmit={handleSubmit}>
        <Autocomplete
          id="home-search"
          open={open}
          onOpen={() => setOpen(true)}
          onClose={() => {
            setOpen(false);
            manualHighlightRef.current = null;
          }}
          options={options}
          value={null}
          inputValue={input}
          onInputChange={(_, next, reason) => {
            if (reason !== 'reset') {
              manualHighlightRef.current = null;
              setInput(next);
            }
          }}
          onChange={(_, option) => option && choose(option)}
          onHighlightChange={(_, option) => {
            if (!programmaticHighlightRef.current) {
              manualHighlightRef.current = option?.key ?? null;
            }
          }}
          onKeyDown={handleKeyDown}
          filterOptions={(x) => x}
          groupBy={subjectMode ? (o) => (o.kind === 'Missing' ? '' : o.kind) : undefined}
          renderGroup={
            subjectMode
              ? (params) => (
                  <li key={params.key}>
                    {params.group && (
                      <ListSubheader component="div" className="MuiAutocomplete-groupLabel" sx={{ bgcolor: 'background.paper', top: -8 }}>
                        {params.group}
                      </ListSubheader>
                    )}
                    <Box
                      component="ul"
                      className={params.group ? 'MuiAutocomplete-groupUl' : undefined}
                      sx={{ p: 0, m: 0, listStyle: 'none', ...(params.group && { '& .MuiAutocomplete-option': { pl: 3 } }) }}
                    >
                      {params.children}
                    </Box>
                  </li>
                )
              : undefined
          }
          getOptionLabel={(o) => describeOption(o).title}
          getOptionKey={(o) => o.key}
          getOptionDisabled={(o) => o.kind === 'Missing'}
          isOptionEqualToValue={(a, b) => a.key === b.key}
          autoHighlight={subjectMode ? !typedCourseCode || Boolean(exactOption) : true}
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

      <Typography variant="body2" color="text.secondary" sx={{ mt: { xs: 0.25, sm: 1.25 } }}>
        {subjectMode ? (
          <Link
            component="button"
            type="button"
            onClick={() => switchTo('school')}
            sx={{ ...BAND_LINK, fontWeight: 400, color: 'primary.main', display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 'auto' } }}
          >
            I want a different school
          </Link>
        ) : (
          chosen && school && (
            <Link
              component="button"
              type="button"
              onClick={() => switchTo('subject')}
              sx={{ ...BAND_LINK, fontWeight: 400, color: 'primary.main', display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 'auto' } }}
            >
              Back to {school.name}
            </Link>
          )
        )}
      </Typography>
    </Box>
  );
}
