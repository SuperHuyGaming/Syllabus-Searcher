import { useState } from 'react';
import { Button, Snackbar } from '@mui/material';
import ShareIcon from '@mui/icons-material/Share';

async function copyUrl(url) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(url);
    return;
  }
  const input = document.createElement('textarea');
  input.value = url;
  input.setAttribute('readonly', '');
  input.style.position = 'fixed';
  input.style.opacity = '0';
  document.body.appendChild(input);
  input.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(input);
  if (!ok) throw new Error('copy failed');
}

// Shares the current page via the Web Share API when available, or copies the link
// and shows a "Link copied" toast otherwise.
export default function ShareButton({ title, text }) {
  const [copied, setCopied] = useState(false);

  const handleShare = async () => {
    const url = window.location.href;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: title || text, text, url });
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return;
      }
    }
    try {
      await copyUrl(url);
      setCopied(true);
    } catch {
      setCopied('failed');
    }
  };

  return (
    <>
      <Button
        size="small"
        variant="outlined"
        startIcon={<ShareIcon />}
        onClick={handleShare}
        sx={{ minHeight: { xs: 44, sm: 34 }, whiteSpace: 'nowrap' }}
      >
        Share
      </Button>
      <Snackbar
        open={Boolean(copied)}
        autoHideDuration={3000}
        onClose={() => setCopied(false)}
        message={copied === 'failed' ? "Couldn't copy the link. Copy it from the address bar." : 'Link copied'}
      />
    </>
  );
}
