import { useEffect, useState } from 'react';
import DemoPage from './pages/DemoPage';
import ViewerPage from './pages/ViewerPage';
import StudioPage from './pages/StudioPage';
import OverlayPage from './pages/OverlayPage';
import { useInspector } from './lib/live';
import { ModeBadge } from './components/FiberInspector';

type Route =
  | { name: 'demo' }
  | { name: 'studio' }
  | { name: 'viewer'; id: string }
  | { name: 'overlay'; id: string };

function parseRoute(): Route {
  // Support both server paths (/app/demo, /app/c/:id, /app/overlay/:id)
  // and static-file hash routes (app.html#/demo, app.html#/c/:id).
  const p = location.pathname;
  let m = p.match(/^\/app\/c\/([^/]+)/); if (m) return { name: 'viewer', id: m[1] };
  m = p.match(/^\/app\/overlay\/([^/]+)/); if (m) return { name: 'overlay', id: m[1] };
  if (p.startsWith('/app/studio')) return { name: 'studio' };
  if (p.startsWith('/app/demo')) return { name: 'demo' };
  const h = location.hash.replace(/^#/, '');
  m = h.match(/^\/c\/([^/?]+)/); if (m) return { name: 'viewer', id: m[1] };
  m = h.match(/^\/overlay\/([^/?]+)/); if (m) return { name: 'overlay', id: m[1] };
  if (h.startsWith('/studio')) return { name: 'studio' };
  return { name: 'demo' };
}

function TopBar({ route }: { route: Route }) {
  const { inspector } = useInspector(15000);
  const href = (r: string) => (location.pathname.startsWith('/app/') ? `/app/${r}` : `#/${r}`);
  return (
    <header className="topbar">
      <a className="topbar__logo" href="/">Clutch Pot</a>
      <nav className="topbar__nav" aria-label="App">
        <a className={route.name === 'demo' ? 'is-on' : ''} href={href('demo')}>Demo</a>
        <a className={route.name === 'studio' ? 'is-on' : ''} href={href('studio')}>Studio</a>
      </nav>
      <div className="topbar__spacer" />
      <ModeBadge inspector={inspector} />
    </header>
  );
}

export default function App() {
  const [route, setRoute] = useState<Route>(parseRoute);
  useEffect(() => {
    const on = () => setRoute(parseRoute());
    addEventListener('popstate', on);
    addEventListener('hashchange', on);
    return () => { removeEventListener('popstate', on); removeEventListener('hashchange', on); };
  }, []);

  if (route.name === 'overlay') return <OverlayPage id={route.id} />;

  return (
    <div className="app-shell">
      <TopBar route={route} />
      {route.name === 'demo' && <DemoPage />}
      {route.name === 'studio' && <StudioPage />}
      {route.name === 'viewer' && <ViewerPage id={route.id} />}
    </div>
  );
}
