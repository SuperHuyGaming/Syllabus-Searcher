import { forwardRef, useCallback, useEffect, useRef, useState } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Autocomplete, Box, Button, InputAdornment, Link, ListSubheader, Stack, TextField, Typography, useMediaQuery } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import SearchIcon from '@mui/icons-material/Search';
import SchoolIcon from '@mui/icons-material/School';
import ListIcon from '@mui/icons-material/ViewList';
import CourseIcon from '@mui/icons-material/Description';
import PersonIcon from '@mui/icons-material/Person';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { api } from '../api';
import { DEFAULT_SCHOOL, coursePath, deptOf, displayCourse, isLiveSchool, normalizeCourse, withoutSchool } from '../lib/courses';
import { countLabel } from '../lib/plural';
import { professorPath } from '../lib/professors';
import { matchSchools, popularSubjects, subjectSuggestions } from '../lib/suggest';
import { schoolHome, useSchool } from './School';
import { RADIUS, pillSearchButtonSx, pillSearchSx, screenReaderOnlySx } from '../theme';

// The text once the user stops typing for a moment, so search doesn't run on every key.
function useDebounced(value, ms = 250) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

const ICONS = { Schools: SchoolIcon, Subjects: ListIcon, Courses: CourseIcon, Professors: PersonIcon, Missing: InfoOutlinedIcon, Hint: SearchIcon };

export const NO_SCHOOLS_TEXT = 'No school matches. More schools are coming.';

export const SEARCH_HTML_INPUT_PROPS = {
  enterKeyHint: 'search',
  inputMode: 'search',
  autoComplete: 'off',
  autoCorrect: 'off',
  autoCapitalize: 'off',
  spellCheck: false,
};

const EMPTY_HINT_OPTION = {
  kind: 'Hint',
  key: 'hint:search',
  item: { text: 'Type a course like CS 310, a subject, or a professor' },
};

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
  if (kind === 'Hint') return { title: item.text, line: '' };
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
  const isHint = option.kind === 'Hint';
  const isStatic = option.kind === 'Missing' || isHint;
  const itemProps = isStatic ? { ...props, onClick: undefined, onMouseMove: undefined, onTouchStart: undefined } : props;
  return (
    <Box
      component="li"
      key={key}
      {...itemProps}
      onMouseDown={isStatic ? (e) => e.preventDefault() : itemProps.onMouseDown}
      sx={{
        gap: { xs: 1.25, sm: 1.5 },
        borderBottom: 1,
        borderColor: 'divider',
        ...(isHint
          ? { py: 1, px: 1.5, minHeight: 'auto' }
          : { minHeight: { xs: 52, sm: 'auto' }, py: { xs: 0.875, sm: '6px' }, px: { xs: 1.5, sm: 2 } }),
        ...(isStatic && { '&[aria-disabled="true"]': { opacity: 1 }, cursor: 'default' }),
      }}
    >
      <Icon fontSize="small" color="action" aria-hidden sx={{ fontSize: { xs: 20, sm: '1.25rem' }, flexShrink: 0 }} />
      <Box sx={{ minWidth: 0, flexGrow: 1 }}>
        <Typography
          sx={{
            fontWeight: isHint ? 400 : 500,
            color: isHint ? 'text.secondary' : undefined,
            fontSize: { xs: isHint ? '0.8125rem' : '0.925rem', sm: '1rem' },
            lineHeight: { xs: 1.28, sm: 1.3 },
            ...(!isStatic && {
              whiteSpace: { xs: 'nowrap', sm: 'normal' },
              overflow: { xs: 'hidden', sm: 'visible' },
              textOverflow: { xs: 'ellipsis', sm: 'clip' },
            }),
          }}
        >
          {title}
        </Typography>
        {line && (
          <Typography
            variant="body2"
            color="text.secondary"
            noWrap={!isStatic}
            sx={{ fontSize: { xs: '0.78rem', sm: '0.875rem' }, lineHeight: { xs: 1.25, sm: 1.43 } }}
          >
            {line}
          </Typography>
        )}
      </Box>
      {count && (
        <Typography
          variant="caption"
          sx={{
            flexShrink: 0,
            fontWeight: 500,
            fontSize: { xs: '0.72rem', sm: '0.8125rem' },
            lineHeight: { xs: 1.3, sm: 1.45 },
            px: { xs: 0.75, sm: 1 },
            py: { xs: 0.125, sm: 0.25 },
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

// Collapses hero copy above the search box on phones without changing desktop layout or margins.
export function HeroCollapse({ collapsed, children }) {
  return (
    <Box
      aria-hidden={collapsed || undefined}
      inert={collapsed || undefined}
      sx={{
        display: { xs: 'grid', sm: 'block' },
        gridTemplateRows: { xs: collapsed ? '0fr' : '1fr', sm: 'none' },
        opacity: { xs: collapsed ? 0 : 1, sm: 1 },
        transition: { xs: 'grid-template-rows 180ms cubic-bezier(0.2, 0, 0, 1), opacity 140ms ease', sm: 'none' },
        '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
      }}
    >
      <Box sx={{ minHeight: 0, overflow: { xs: collapsed ? 'hidden' : 'visible', sm: 'visible' } }}>{children}</Box>
    </Box>
  );
}

// Manages phone focus mode: collapses hero, scrolls the field under the sticky header,
// and sizes the popup listbox from window.visualViewport so the keyboard never covers it.
export function usePhoneSearchFocus({ isPhone, fieldRef, inputValue, open, onFocusModeChange }) {
  const [phoneFocused, setPhoneFocused] = useState(false);
  const [listboxMaxHeight, setListboxMaxHeight] = useState('60vh');
  const mountedRef = useRef(false);
  const programmaticFocusRef = useRef(false);

  const active = isPhone && (phoneFocused || Boolean(inputValue.trim()));
  const activeRef = useRef(active);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    onFocusModeChange?.(active);
  }, [active, onFocusModeChange]);

  const updateListboxMaxHeight = useCallback(() => {
    if (!isPhone) return;
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    const el = fieldRef.current;
    if (!vv || !el) {
      setListboxMaxHeight('60vh');
      return;
    }
    // Measure the input row only: on phones the suggestions render inside the form too.
    const field = el.querySelector('.MuiAutocomplete-root') ?? el;
    const rect = field.getBoundingClientRect();
    const vvBottom = (vv.offsetTop || 0) + vv.height;
    // In focus mode the field settles 8px under the sticky header once the headline has folded,
    // so measure from there instead of from wherever the fold animation has it right now.
    let fieldBottom = rect.bottom;
    if (activeRef.current) {
      const headerBottom = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
      fieldBottom = (vv.offsetTop || 0) + headerBottom + 8 + field.offsetHeight;
    }
    // Subtract 14px (4px Paper mt + 2px Paper border + 8px clearance above keyboard).
    const available = Math.floor(vvBottom - fieldBottom - 14);
    setListboxMaxHeight(`${Math.max(140, available)}px`);
  }, [isPhone, fieldRef]);

  useEffect(() => {
    if (!isPhone || !active) return undefined;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    const scrollIntoFocus = () => {
      const el = fieldRef.current;
      if (!el) return;
      const headerBottom = document.querySelector('header')?.getBoundingClientRect().bottom ?? 0;
      const rect = el.getBoundingClientRect();
      const targetTop = Math.max(0, window.scrollY + rect.top - headerBottom - 8);
      if (Math.abs(rect.top - (headerBottom + 8)) > 2) {
        window.scrollTo({ top: targetTop, behavior: reducedMotion ? 'auto' : 'smooth' });
      }
      updateListboxMaxHeight();
    };
    updateListboxMaxHeight();
    const timer = window.setTimeout(scrollIntoFocus, reducedMotion ? 0 : 190);
    return () => window.clearTimeout(timer);
  }, [isPhone, active, fieldRef, updateListboxMaxHeight]);

  useEffect(() => {
    if (!isPhone || (!active && !open)) return undefined;
    updateListboxMaxHeight();
    const vv = window.visualViewport;
    vv?.addEventListener('resize', updateListboxMaxHeight);
    vv?.addEventListener('scroll', updateListboxMaxHeight);
    window.addEventListener('resize', updateListboxMaxHeight);
    window.addEventListener('scroll', updateListboxMaxHeight, { passive: true });
    return () => {
      vv?.removeEventListener('resize', updateListboxMaxHeight);
      vv?.removeEventListener('scroll', updateListboxMaxHeight);
      window.removeEventListener('resize', updateListboxMaxHeight);
      window.removeEventListener('scroll', updateListboxMaxHeight);
    };
  }, [isPhone, active, open, updateListboxMaxHeight]);

  const handleFocus = useCallback(() => {
    if (!isPhone || !mountedRef.current || programmaticFocusRef.current) return;
    setPhoneFocused(true);
  }, [isPhone]);

  // A finished tap on a field that already has focus (it autofocuses on load) fires no focus
  // event, so the click starts focus mode too. Click comes after the touch ends, once iOS has
  // placed the caret, so moving the field then can't steal the tap.
  const handleClick = useCallback(() => {
    if (isPhone && fieldRef.current?.contains(document.activeElement)) setPhoneFocused(true);
  }, [isPhone, fieldRef]);

  const handleBlur = useCallback(() => {
    if (isPhone) setPhoneFocused(false);
  }, [isPhone]);

  const deactivate = useCallback(() => {
    setPhoneFocused(false);
  }, []);

  const runProgrammaticFocus = useCallback((fn) => {
    programmaticFocusRef.current = true;
    try {
      fn();
    } finally {
      programmaticFocusRef.current = false;
    }
  }, []);

  return { active, listboxMaxHeight, deactivate, handleFocus, handleClick, handleBlur, runProgrammaticFocus };
}

// On phones the suggestions sit in the page flow right under the field, like a search screen,
// instead of floating in a Popper. A floating list let the page show through around it and
// jumped while the headline folded and the page scrolled; an in-flow list moves with the field.
const InlinePopup = forwardRef(function InlinePopup(props, ref) {
  // Drop the Popper-only props so they don't land on the div.
  // eslint-disable-next-line no-unused-vars
  const { open, anchorEl, disablePortal, keepMounted, modifiers, placement, popperOptions, popperRef, transition, ownerState, style, className, children, ...rest } = props;
  if (!open) return null;
  return (
    <div ref={ref} className={className} {...rest} style={{ position: 'static', width: '100%', textAlign: 'left' }}>
      {children}
    </div>
  );
});

export function phoneSearchSlots(isPhone) {
  return isPhone ? { popper: InlinePopup } : undefined;
}

export function phoneSearchSlotProps(isPhone, listboxMaxHeight) {
  if (!isPhone) return undefined;
  return {
    listbox: { sx: { maxHeight: listboxMaxHeight } },
    // At least as tall as the room above the keyboard, so the page below is pushed out of view
    // instead of peeking between the list and the keyboard.
    paper: { sx: { mt: '4px', minHeight: listboxMaxHeight, boxShadow: 'none' } },
  };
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
export default function HomeSearch({
  departments,
  onSubject,
  onModeChange,
  onPhoneFocusChange,
  inputRef: externalRef,
  focusTrigger = 0,
  compact = false,
  children,
}) {
  const { school, schools, chosen, setSchool } = useSchool();
  const navigate = useNavigate();
  const theme = useTheme();
  const isPhone = useMediaQuery(theme.breakpoints.down('sm'));
  const [mode, setMode] = useState(chosen ? 'subject' : 'school');
  const [input, setInput] = useState('');
  const [open, setOpen] = useState(false);
  const internalRef = useRef(null);
  const inputRef = externalRef || internalRef;
  const fieldRef = useRef(null);
  const manualHighlightRef = useRef(null);
  const programmaticHighlightRef = useRef(false);
  const subjectMode = mode === 'subject' && Boolean(school);
  const typed = input.trim();
  const q = useDebounced(typed);
  const phoneFocus = usePhoneSearchFocus({
    isPhone,
    fieldRef,
    inputValue: input,
    open,
    onFocusModeChange: onPhoneFocusChange,
  });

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
    error: searchError,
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
  const coursesForInput =
    subjectMode && typed.length >= 2 && q === typed && !isPlaceholderData && !isError && Boolean(found);
  const courseSearchDone = coursesForInput && !isFetching;

  const searchFailed = subjectMode && q === typed && isError && !isFetching;

  const baseOptions = subjectMode
    ? isPhone && typed.length === 0
      ? departments.length > 0
        ? [
            EMPTY_HINT_OPTION,
            ...popularSubjects(departments).map((d) => ({
              kind: 'Subjects',
              group: 'Popular subjects',
              key: `d:${d.code}`,
              item: d,
            })),
          ]
        : []
      : subjectSuggestions({
          departments,
          courses: typed.length >= 2 ? found?.courses || [] : [],
          professors: people?.professors || [],
          text: input,
          trustedCourses: coursesForInput,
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

  const missingText = missingCourse ? describeOption(options[0]) : null;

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
  const { runProgrammaticFocus } = phoneFocus;
  useEffect(() => {
    if (switched.current) runProgrammaticFocus(() => inputRef.current?.focus());
  }, [mode, inputRef, runProgrammaticFocus]);

  useEffect(() => {
    onModeChange?.(subjectMode ? 'subject' : 'school');
  }, [subjectMode, onModeChange]);

  useSlashFocus(inputRef);
  const switchTo = (next) => {
    switched.current = true;
    manualHighlightRef.current = null;
    setOpen(false);
    setInput('');
    phoneFocus.deactivate();
    setMode(next);
  };

  const choose = (option) => {
    if (!option || option.kind === 'Missing' || option.kind === 'Hint') return;
    manualHighlightRef.current = null;
    setOpen(false);
    setInput('');
    phoneFocus.deactivate();
    inputRef.current?.blur();
    if (option.kind === 'Schools') {
      setSchool(option.item.key);
      navigate(schoolHome(option.item.key));
      switchTo('subject');
    } else if (option.kind === 'Subjects') {
      onSubject(option.item);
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
    // The search failed, but a full code is an address: its page says what it finds.
    if (typedCourseCode && searchFailed && !manualHighlightRef.current) {
      e.defaultMuiPrevented = true;
      e.preventDefault();
      choose({ kind: 'Courses', item: { code: typedCourseCode } });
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
    if (typedCourseCode && searchFailed) {
      choose({ kind: 'Courses', item: { code: typedCourseCode } });
      return;
    }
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
  if (searchFailed) noOptions = searchError?.status === 400 ? searchError.message : "Search isn't working right now. Try again in a moment.";

  const compactSubject = compact && subjectMode;

  return (
    <Box sx={{ minWidth: 0 }}>
      <HeroCollapse collapsed={phoneFocus.active}>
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
      </HeroCollapse>
      <Box role="status" sx={screenReaderOnlySx}>
        {missingCourse ? `${missingText.title}. ${missingText.line}` : ''}
      </Box>
      {/* Phone focus mode starts on focus or a finished tap, never on pointerdown: collapsing the
          hero mid-tap moved the input out from under the finger, so iOS dropped the focus and
          never showed the keyboard. */}
      <Box component="form" role="search" ref={fieldRef} onClick={phoneFocus.handleClick} onSubmit={handleSubmit}>
        <Autocomplete
          id="home-search"
          open={open}
          onOpen={() => setOpen(true)}
          onClose={() => {
            setOpen(false);
            manualHighlightRef.current = null;
          }}
          onFocus={phoneFocus.handleFocus}
          onBlur={phoneFocus.handleBlur}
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
          groupBy={subjectMode ? (o) => (o.kind === 'Missing' || o.kind === 'Hint' ? '' : o.group || o.kind) : undefined}
          renderGroup={
            subjectMode
              ? (params) => (
                  <li key={params.key}>
                    {params.group && (
                      <ListSubheader
                        component="div"
                        className="MuiAutocomplete-groupLabel"
                        sx={{
                          bgcolor: 'background.paper',
                          top: { xs: -6, sm: -8 },
                          lineHeight: { xs: '30px', sm: '48px' },
                          fontSize: { xs: '0.75rem', sm: '0.875rem' },
                          fontWeight: { xs: 600, sm: 500 },
                          px: { xs: 1.5, sm: 2 },
                          py: { xs: 0.25, sm: 0 },
                          position: 'sticky',
                          zIndex: 1,
                        }}
                      >
                        {params.group}
                      </ListSubheader>
                    )}
                    <Box
                      component="ul"
                      className={params.group ? 'MuiAutocomplete-groupUl' : undefined}
                      sx={{
                        p: 0,
                        m: 0,
                        listStyle: 'none',
                        ...(params.group && { '& .MuiAutocomplete-option': { pl: { xs: 1.5, sm: 3 } } }),
                      }}
                    >
                      {params.children}
                    </Box>
                  </li>
                )
              : undefined
          }
          getOptionLabel={(o) => describeOption(o).title}
          getOptionKey={(o) => o.key}
          getOptionDisabled={(o) => o.kind === 'Missing' || o.kind === 'Hint'}
          isOptionEqualToValue={(a, b) => a.key === b.key}
          autoHighlight={subjectMode ? Boolean(typed) && (!typedCourseCode || Boolean(exactOption)) : true}
          forcePopupIcon={false}
          loading={subjectMode && typed.length >= 2 && isFetching && !options.length}
          noOptionsText={noOptions}
          renderOption={renderSearchOption}
          slots={phoneSearchSlots(isPhone)}
          slotProps={phoneSearchSlotProps(isPhone, phoneFocus.listboxMaxHeight)}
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
                  ...SEARCH_HTML_INPUT_PROPS,
                  'aria-label': subjectMode ? `Subject, course or professor at ${school.short}` : 'Your school',
                },
              }}
              sx={pillSearchSx}
            />
          )}
          sx={{ width: '100%' }}
        />
      </Box>

      <Box sx={{ mt: { xs: 0.25, sm: 1.25 }, fontSize: '0.875rem', color: 'text.secondary' }}>
        {subjectMode ? (
          <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 2.5, rowGap: 0.5 }}>
            <Link
              component="button"
              type="button"
              onClick={() => switchTo('school')}
              sx={{ ...BAND_LINK, fontWeight: 400, color: 'primary.main', display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 'auto' } }}
            >
              I want a different school
            </Link>
            <Link
              component={RouterLink}
              to={`/search${school.key !== DEFAULT_SCHOOL ? `?school=${school.key}` : ''}`}
              sx={{ ...BAND_LINK, fontWeight: 400, color: 'primary.main', display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 'auto' } }}
            >
              Search inside syllabi
            </Link>
            {/* The header has this link on wider screens. */}
            <Link
              component={RouterLink}
              to={`/topics${school.key !== DEFAULT_SCHOOL ? `?school=${school.key}` : ''}`}
              sx={{ ...BAND_LINK, fontWeight: 400, color: 'primary.main', display: { xs: 'inline-flex', md: 'none' }, alignItems: 'center', minHeight: { xs: 44, sm: 'auto' } }}
            >
              Browse topics
            </Link>
          </Stack>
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
      </Box>
    </Box>
  );
}
