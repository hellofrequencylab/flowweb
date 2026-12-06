import { type Connection, useLive } from '../api/live';
import { HOSTED } from '../hosted/auth';
import { Link } from './router';

const WHERE: Record<Connection, string> = {
  live: 'connected',
  delayed: 'delayed',
  connecting: 'connecting',
  down: 'not connected',
};

/** A quiet source and status line beneath the authenticated workspace. */
export function Footer() {
  const { connection } = useLive();
  const source = HOSTED ? 'Mirror of your machine' : 'fwd on this machine';
  return (
    <footer className="workspace-footer">
      <span className={`site-footer-source is-${connection}`}>
        <span className="flow-pulse-dot" aria-hidden="true" />
        {source}, {WHERE[connection]}
      </span>
      <nav aria-label="Workspace links">
        <Link to="/more">More</Link>
        <a href="/privacy">Privacy</a>
        <a href="/terms">Terms</a>
      </nav>
      <span>FlowWeb™ {new Date().getFullYear()}</span>
    </footer>
  );
}
