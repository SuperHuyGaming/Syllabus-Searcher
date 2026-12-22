import { useState } from 'react';
import { Button, Typography } from '@mui/material';
import { shortText } from '../lib/summary';

// A paragraph cut to its first few sentences, with "Show more" to read the rest.
// `after` (a link, for example) sits at the end of the text, whether it is cut or not.
export default function ShortText({ text, sentences = 4, after = null, ...typography }) {
  const [open, setOpen] = useState(false);
  const short = shortText(text, sentences);
  return (
    <Typography {...typography}>
      {open ? String(text).trim() : short.text}
      {short.cut && (
        <Button
          size="small"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          sx={{
            ml: 0.75,
            // Taller to tap on phones; the margin gives the height back so the lines don't move apart.
            py: { xs: '12px', sm: 0 },
            my: { xs: '-12px', sm: 0 },
            px: 0.5,
            minWidth: 0,
            minHeight: 0,
            textTransform: 'none',
            letterSpacing: 0,
            fontWeight: 500,
            verticalAlign: 'baseline',
          }}
        >
          {open ? 'Show less' : 'Show more'}
        </Button>
      )}
      {after && <> {after}</>}
    </Typography>
  );
}
