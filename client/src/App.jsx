import { lazy, Suspense } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import ErrorBoundary from './components/ErrorBoundary';
import Layout from './components/Layout';
import Home from './pages/Home';
import Course from './pages/Course';

// Home and course pages (where most visits land) are in the main bundle; the rest load when opened.
// Only admins load the Supabase auth code.
const Upload = lazy(() => import('./pages/Upload'));
const Professors = lazy(() => import('./pages/Professors'));
const Professor = lazy(() => import('./pages/Professor'));
const Topics = lazy(() => import('./pages/Topics'));
const Topic = lazy(() => import('./pages/Topic'));
const Search = lazy(() => import('./pages/Search'));
const NotFound = lazy(() => import('./pages/NotFound'));
const Privacy = lazy(() => import('./pages/Privacy'));
const Copyright = lazy(() => import('./pages/Copyright'));
const Admin = lazy(() => import('./pages/Admin'));

export default function App() {
  const { pathname } = useLocation();
  return (
    <ErrorBoundary resetKey={pathname}>
      <Suspense>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Home />} />
            <Route path="courses/:code" element={<Course />} />
            <Route path="professors" element={<Professors />} />
            <Route path="professors/:slug" element={<Professor />} />
            <Route path="topics" element={<Topics />} />
            <Route path="topics/:tag" element={<Topic />} />
            <Route path="search" element={<Search />} />
            <Route path="upload" element={<Upload />} />
            <Route path="privacy" element={<Privacy />} />
            <Route path="copyright" element={<Copyright />} />
            <Route path="admin" element={<Admin />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </Suspense>
    </ErrorBoundary>
  );
}
