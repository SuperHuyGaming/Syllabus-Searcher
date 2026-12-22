import { useRef, useState } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import {
  Autocomplete,
  Box,
  Button,
  Card,
  Chip,
  Divider,
  InputAdornment,
  Link,
  Stack,
  TextField,
  Typography,
  useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import SearchIcon from '@mui/icons-material/Search';
import {
  HeroCollapse,
  NO_SCHOOLS_TEXT,
  SEARCH_HTML_INPUT_PROPS,
  describeOption,
  phoneSearchSlotProps,
  phoneSearchSlots,
  renderSearchOption,
  toSchoolOption,
  usePhoneSearchFocus,
  useSlashFocus,
} from './HomeSearch';
import { schoolHome, useSchool } from './School';
import { DEFAULT_SCHOOL } from '../lib/courses';
import { matchSchools } from '../lib/suggest';
import { RADIUS, SERIF, pillSearchButtonSx } from '../theme';

// Focused first-visit landing on a calm plain ground: one serif headline, one school
// search pill, a quiet GMU link.
export default function LandingHero() {
  const { schools, setSchool } = useSchool();
  const navigate = useNavigate();
  const theme = useTheme();
  const isPhone = useMediaQuery(theme.breakpoints.down('sm'));
  const [input, setInput] = useState('');
  const [open, setOpen] = useState(false);
  const inputRef = useRef(null);
  const fieldRef = useRef(null);
  const phoneFocus = usePhoneSearchFocus({ isPhone, fieldRef, inputValue: input, open });

  useSlashFocus(inputRef);

  const selectSchool = (key) => {
    setOpen(false);
    setInput('');
    phoneFocus.deactivate();
    inputRef.current?.blur();
    setSchool(key);
    navigate(schoolHome(key));
  };

  const options = matchSchools(schools, input).map(toSchoolOption);

  return (
    <Box
      component="section"
      aria-label="Find a syllabus"
      sx={{
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        textAlign: 'center',
        px: { xs: 2, sm: 3, md: 4 },
        pt: { xs: phoneFocus.active ? 1 : '8vh', sm: '11vh', md: '14vh' },
        pb: { xs: 5, sm: 7 },
        transition: { xs: 'padding-top 180ms cubic-bezier(0.2, 0, 0, 1)', sm: 'none' },
        '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
      }}
    >
      <Box
        sx={{
          width: '100%',
          maxWidth: 720,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
        }}
      >
        <HeroCollapse collapsed={phoneFocus.active}>
          <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            <Typography
              variant="h1"
              sx={{
                fontFamily: SERIF,
                fontWeight: 600,
                color: 'text.primary',
                fontSize: 'clamp(40px, 6vw, 72px)',
                lineHeight: 1.05,
                letterSpacing: '-0.025em',
                maxWidth: '14ch',
                textWrap: 'balance',
                mb: 2,
              }}
            >
              Find a syllabus at your school
            </Typography>

            <Typography
              sx={{
                color: 'text.secondary',
                fontSize: { xs: '1rem', sm: '1.125rem' },
                lineHeight: 1.5,
                maxWidth: '52ch',
                mb: { xs: 3, sm: 4 },
              }}
            >
              Past syllabi, grading breakdowns and policies shared by students.
            </Typography>
          </Box>
        </HeroCollapse>

        <Box
          component="form"
          role="search"
          ref={fieldRef}
          onClick={phoneFocus.handleClick}
          onSubmit={(e) => {
            e.preventDefault();
            if (input.trim() && options.length > 0) selectSchool(options[0].item.key);
            else inputRef.current?.focus();
          }}
          sx={{ width: '100%', maxWidth: 640 }}
        >
          <Autocomplete
            id="home-search"
            open={open}
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            onFocus={phoneFocus.handleFocus}
            onBlur={phoneFocus.handleBlur}
            options={options}
            value={null}
            inputValue={input}
            onInputChange={(_, next, reason) => reason !== 'reset' && setInput(next)}
            onChange={(_, option) => option && selectSchool(option.item.key)}
            filterOptions={(x) => x}
            getOptionLabel={(o) => describeOption(o).title}
            getOptionKey={(o) => o.key}
            isOptionEqualToValue={(a, b) => a.key === b.key}
            autoHighlight
            forcePopupIcon={false}
            noOptionsText={NO_SCHOOLS_TEXT}
            renderOption={renderSearchOption}
            slots={phoneSearchSlots(isPhone)}
            slotProps={phoneSearchSlotProps(isPhone, phoneFocus.listboxMaxHeight)}
            renderInput={(params) => (
              <TextField
                {...params}
                inputRef={inputRef}
                placeholder="Enter your school"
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
                          <Button
                            type="submit"
                            variant="contained"
                            sx={{ ...pillSearchButtonSx, minHeight: 44 }}
                          >
                            Search
                          </Button>
                        </InputAdornment>
                      </>
                    ),
                  },
                  htmlInput: {
                    ...(params.slotProps?.htmlInput ?? params.inputProps),
                    ...SEARCH_HTML_INPUT_PROPS,
                    'aria-label': 'Your school',
                  },
                }}
                sx={(theme) => ({
                  '& .MuiOutlinedInput-root': {
                    bgcolor: '#ffffff',
                    color: 'text.primary',
                    borderRadius: `${RADIUS.pill}px`,
                    minHeight: { xs: 54, sm: 58 },
                    pl: { xs: 1.5, sm: 2.25 },
                    pr: '7px !important',
                    fontSize: { xs: '0.95rem', sm: '1.05rem' },
                    boxShadow: '0 1px 2px rgba(16, 32, 26, 0.06), 0 8px 24px rgba(16, 32, 26, 0.08)',
                    transition: 'box-shadow 180ms ease, border-color 180ms ease',
                    ...theme.applyStyles('dark', {
                      bgcolor: '#151d18',
                      boxShadow: '0 1px 2px rgba(0, 0, 0, 0.28), 0 8px 24px rgba(0, 0, 0, 0.32)',
                    }),
                  },
                  '& .MuiOutlinedInput-notchedOutline': {
                    borderColor: 'var(--mui-palette-surface-line)',
                  },
                  '& .MuiOutlinedInput-root:hover .MuiOutlinedInput-notchedOutline': {
                    borderColor: 'var(--mui-palette-surface-lineStrong)',
                  },
                  '& .MuiOutlinedInput-root.Mui-focused': {
                    boxShadow:
                      '0 0 0 3px color-mix(in oklab, var(--mui-palette-primary-main) 20%, transparent), 0 8px 24px rgba(16, 32, 26, 0.08)',
                  },
                  '& .MuiOutlinedInput-root.Mui-focused .MuiOutlinedInput-notchedOutline': {
                    borderColor: 'primary.main',
                    borderWidth: 2,
                  },
                  '& .MuiAutocomplete-clearIndicator': { color: 'text.secondary' },
                  '& input::placeholder': { color: 'text.secondary', opacity: 0.85 },
                })}
              />
            )}
            sx={{ width: '100%' }}
          />
        </Box>

        <Link
          component={RouterLink}
          to={schoolHome(DEFAULT_SCHOOL)}
          onClick={phoneFocus.deactivate}
          sx={{
            mt: 2,
            color: 'primary.main',
            fontSize: '0.9375rem',
            fontWeight: 500,
            px: 1.5,
            py: 1,
            minHeight: 44,
            display: 'inline-flex',
            alignItems: 'center',
            borderRadius: `${RADIUS.sm}px`,
            textUnderlineOffset: '4px',
          }}
        >
          Browse George Mason University
        </Link>
      </Box>

    </Box>
  );
}
