import { NavLink } from "react-router-dom";
import Icon from './Icon';
import { usePersistentState } from '../lib/usePersistentState';
import './BottomNav.css'
export default function BottomNav() {
    const [restoring] = usePersistentState('driveBackup.restoring', false);
    const links = [
        { to: '/image', label: 'Images', icon: 'images' as const },
        { to: '/category', label: 'Quizzes', icon: 'quiz' as const },
        { to: '/assistant', label: 'Assistant', icon: 'brain' as const },
        { to: '/dashboard', label: 'Progress', icon: 'chart' as const },
        { to: '/ai', label: 'Settings', icon: 'settings' as const },
    ];

    return (
        <nav className="bottom-nav" aria-label="Main navigation" inert={restoring}>
            <div className="nav-brand" aria-label="Knowledge Retention">
                <span className="nav-brand__mark"><Icon name="brain" size={24} /></span>
                <span className="nav-brand__copy"><strong>Knowledge</strong><small>Retention</small></span>
            </div>
            <div className="nav-items">
                {links.map((link) => (
                    <NavLink
                        key={link.to}
                        className={({ isActive }) => isActive ? "nav-link nav-link-active" : "nav-link"}
                        to={link.to}
                    >
                        <span className="nav-link__icon"><Icon name={link.icon} size={22} /></span>
                        <span className="nav-link__copy"><strong>{link.label}</strong></span>
                    </NavLink>
                ))}
            </div>
        </nav>
    );
}
