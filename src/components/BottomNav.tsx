import { NavLink } from "react-router-dom";
import Icon from './Icon';
import './BottomNav.css'
export default function BottomNav() {
    const links = [
        { to: '/image', label: 'Images', detail: 'Browse your library', icon: 'images' as const },
        { to: '/category', label: 'Quizzes', detail: 'Learn and organise', icon: 'quiz' as const },
        { to: '/dashboard', label: 'Progress', detail: 'Review your results', icon: 'chart' as const },
        { to: '/ai', label: 'Settings', detail: 'AI and reminders', icon: 'settings' as const },
    ];

    return (
        <nav className="bottom-nav" aria-label="Main navigation">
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
                        <span className="nav-link__copy"><strong>{link.label}</strong><small>{link.detail}</small></span>
                    </NavLink>
                ))}
            </div>
            <div className="nav-footer">Your private learning workspace</div>
        </nav>
    );
}
