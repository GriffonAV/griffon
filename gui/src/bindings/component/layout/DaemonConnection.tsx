import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { MonitorUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { invoke } from '@tauri-apps/api/core';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { DaemonConnectionDialog } from './DaemonConnectionDialog';

type DaemonStatusEvent = {
    status: string;
    error?: string;
};

type ConnectionStatus = 'unknown' | 'connected' | 'disconnected';

const POPUP_DELAY_MS = 2000;
const RETRY_TIMEOUT_MS = 5000;

function DaemonConnection() {
    const [status, setStatus] = useState<ConnectionStatus>('unknown');
    const [errorMsg, setErrorMsg] = useState<string>('');
    const [lastAttemptAt, setLastAttemptAt] = useState<Date | null>(null);
    const [isPopupOpen, setIsPopupOpen] = useState(false);
    const [isRetrying, setIsRetrying] = useState(false);
    const [retryError, setRetryError] = useState('');
    const isPopupArmed = useRef(true);

    useEffect(() => {
        let active = true;
        let unlistenStatus: (() => void) | null = null;

        const init = async () => {
            try {
                unlistenStatus = await listen<DaemonStatusEvent | string>('daemon-status', (event) => {
                    const payload = event.payload;
                    const isConnected = typeof payload === 'object' && payload !== null
                        ? payload.status === 'Connected'
                        : payload === 'Connected';
                    setStatus(isConnected ? 'connected' : 'disconnected');
                    setErrorMsg(typeof payload === 'object' && payload !== null ? payload.error ?? '' : '');
                    setLastAttemptAt(new Date());
                    setIsRetrying(false);
                });
                if (!active) {
                    unlistenStatus();
                    return;
                }

                const initialStatus = await invoke<boolean>('get_daemon_status');
                if (active) {
                    setStatus((current) => current === 'unknown'
                        ? initialStatus ? 'connected' : 'disconnected'
                        : current);
                }
            } catch (error) {
                console.error('Failed to read the daemon connection status:', error);
                if (active) setStatus((current) => current === 'unknown' ? 'disconnected' : current);
            }
        };

        void init();

        return () => {
            active = false;
            unlistenStatus?.();
        };
    }, []);

    useEffect(() => {
        if (status === 'connected') {
            isPopupArmed.current = true;
            setIsPopupOpen(false);
            setRetryError('');
            return;
        }
        if (status !== 'disconnected' || !isPopupArmed.current) return;

        const timer = window.setTimeout(() => {
            isPopupArmed.current = false;
            setIsPopupOpen(true);
        }, POPUP_DELAY_MS);
        return () => window.clearTimeout(timer);
    }, [status]);

    useEffect(() => {
        if (!isRetrying) return;
        const timer = window.setTimeout(() => setIsRetrying(false), RETRY_TIMEOUT_MS);
        return () => window.clearTimeout(timer);
    }, [isRetrying]);

    const handleForceReconnect = async () => {
        setRetryError('');
        setIsRetrying(true);
        try {
            await invoke('force_reconnect');
        } catch (error) {
            console.error('Failed to force reconnect:', error);
            setRetryError(String(error));
            setIsRetrying(false);
        }
    };

    const isConnected = status === 'connected';
    const isDisconnected = status === 'disconnected';

    return (
        <>
            <Tooltip>
                <TooltipTrigger asChild>
                    <Button
                        onClick={() => {
                            if (isDisconnected) {
                                isPopupArmed.current = false;
                                setIsPopupOpen(true);
                            } else {
                                void handleForceReconnect();
                            }
                        }}
                        className={`cursor-pointer ${isConnected
                            ? 'text-green-500'
                            : isDisconnected
                                ? 'text-destructive'
                                : 'text-muted-foreground opacity-50'}`}
                        variant="ghost"
                        aria-label={isDisconnected ? 'Background Service disconnected' : 'Background Service status'}
                    >
                        <MonitorUp />
                    </Button>
                </TooltipTrigger>
                <TooltipContent>
                    {isConnected ? (
                        <p>Background Service is connected. Click to restart connection.</p>
                    ) : isDisconnected ? (
                        <p>Background Service disconnected. Click for details and how to fix it.</p>
                    ) : (
                        <p>Connecting to the Background Service…</p>
                    )}
                </TooltipContent>
            </Tooltip>

            <DaemonConnectionDialog
                open={isPopupOpen && isDisconnected}
                onOpenChange={setIsPopupOpen}
                error={errorMsg}
                lastAttemptAt={lastAttemptAt}
                isRetrying={isRetrying}
                retryError={retryError}
                onRetry={() => void handleForceReconnect()}
            />
        </>
    );
}

export default DaemonConnection;
