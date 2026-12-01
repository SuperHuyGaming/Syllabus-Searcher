import { Box } from '@mui/material';

// The page's one content width: 1280 wide with equal side margins (80 on desktop, 24 on a phone),
// so the header, the hero, the course list and the footer share the same left and right lines.
export default function Wrap({ sx, ...props }) {
  return <Box {...props} sx={[{ width: '100%', maxWidth: 1440, mx: 'auto', px: { xs: 3, md: 10 } }, ...(Array.isArray(sx) ? sx : [sx])]} />;
}
