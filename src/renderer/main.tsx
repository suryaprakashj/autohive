import { createRoot } from 'react-dom/client';
import '@fontsource/inter/400.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/700.css';
import './themes.css';
import './styles.css';
import { App } from './App';
import { applyAppearance } from './theme';

// Colours first, so the window never flashes in the wrong theme.
applyAppearance();

createRoot(document.getElementById('root')!).render(<App />);
