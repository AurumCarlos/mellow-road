import './ui/styles.css';
import { Game } from './game';

const app = document.getElementById('app');
if (app) new Game(app);
