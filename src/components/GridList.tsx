import { useRef } from 'react';
import { playSound } from '../lib/sounds';
import './GridList.css';

type Props<T> = {
    items: T[];
    getId: (item: T) => string;
    getTitle: (item: T) => string;
    getSubtitle?: (item: T) => string;
    isSelected?: (item: T) => boolean;
    isConfirmed?: (item: T) => boolean;
    isMuted?: (item: T) => boolean;
    onItemClick: (item: T) => void;
    onItemLongPress?: (item: T) => void;
    renderVisual: (item: T) => React.ReactNode;
    className?: string;
};

export default function GridList<T>({
    items,
    getId,
    getTitle,
    getSubtitle,
    isSelected,
    isConfirmed,
    isMuted,
    onItemClick,
    onItemLongPress,
    renderVisual,
    className,
}: Props<T>) {
    const interactRef = useRef({ preventClick: false });

    return (
        <div className={`gridlist ${className ?? ''}`}>
            {items.map((item) => {
                let pressTimer: ReturnType<typeof setTimeout>;
                const selected = isSelected?.(item) ?? false;
                const confirmed = !selected && (isConfirmed?.(item) ?? false);

                return (
                    <div
                        key={getId(item)}
                        className={`card ${selected ? 'selected' : ''} ${confirmed ? 'confirmed' : ''} ${isMuted?.(item) ? 'category-muted' : ''}`}
                        role="button"
                        tabIndex={0}
                        aria-label={getTitle(item)}
                        aria-pressed={selected || undefined}
                        onPointerDown={() => {
                            interactRef.current.preventClick = false;
                            pressTimer = setTimeout(() => {
                                interactRef.current.preventClick = true;
                                if (onItemLongPress) playSound('tap');
                                onItemLongPress?.(item);
                            }, 500);
                        }}
                        onPointerUp={() => clearTimeout(pressTimer)}
                        onPointerLeave={() => clearTimeout(pressTimer)}
                        onClick={() => {
                            clearTimeout(pressTimer);
                            if (!interactRef.current.preventClick) {
                                onItemClick(item);
                            }
                        }}
                        onKeyDown={(event) => {
                            if (event.key !== 'Enter' && event.key !== ' ') return;
                            event.preventDefault();
                            playSound('tap');
                            onItemClick(item);
                        }}
                    >
                        {renderVisual(item)}
                        <div className="title">{getTitle(item)}</div>
                        {getSubtitle && <div className="card-subtitle">{getSubtitle(item)}</div>}
                        {selected && <div className="selection-indicator">✓</div>}
                        {confirmed && <div className="selection-indicator confirmed-indicator">✓</div>}
                    </div>
                );
            })}
        </div>
    );
}
