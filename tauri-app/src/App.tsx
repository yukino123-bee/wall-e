import { ChatView } from './views/ChatView';
import { SnipView } from './views/SnipView';
import { ToggleView } from './views/ToggleView';

export function App() {
  const view = new URLSearchParams(window.location.search).get('view') || 'chat';
  if (view === 'toggle') return <ToggleView />;
  if (view === 'snip') return <SnipView />;
  return <ChatView />;
}
