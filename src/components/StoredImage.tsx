import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { resolveStoredImageSource } from '../lib/storedFiles';
import Icon from './Icon';
import './StoredImage.css';

interface StoredImageProps {
    path: string;
    externalBasePath?: string;
    alt: string;
    className?: string;
    style?: CSSProperties;
    draggable?: boolean;
    fallbackName?: string;
    onLoad?: () => void;
    onError?: () => void;
}

export default function StoredImage({ path, externalBasePath = '', alt, className, style, draggable, fallbackName = '', onLoad, onError }: StoredImageProps) {
    const sourceKey = `${externalBasePath}\n${path}\n${fallbackName}`;
    const [resolved, setResolved] = useState({ key: '', source: '', failed: false });

    useEffect(() => {
        let active = true;
        void resolveStoredImageSource(path, externalBasePath, fallbackName)
            .then((source) => {
                if (active) setResolved({ key: sourceKey, source, failed: false });
            })
            .catch((error) => {
                console.warn(`Could not load image "${path}":`, error);
                if (active) setResolved({ key: sourceKey, source: '', failed: true });
            });
        return () => {
            active = false;
        };
    }, [externalBasePath, fallbackName, path, sourceKey]);

    const source = resolved.key === sourceKey ? resolved.source : '';
    const failed = resolved.key === sourceKey && resolved.failed;
    if (!source) {
        return (
            <span
                className={`${className ?? ''} stored-image-placeholder ${failed ? 'failed' : 'loading'}`}
                style={style}
                role="img"
                aria-label={failed ? `${alt} image unavailable` : `${alt} image loading`}
            >
                <Icon name="images" size={24} />
            </span>
        );
    }
    return (
        <img
            className={className}
            src={source}
            alt={alt}
            style={style}
            draggable={draggable}
            onLoad={onLoad}
            onError={() => { setResolved({ key: sourceKey, source: '', failed: true }); onError?.(); }}
        />
    );
}
