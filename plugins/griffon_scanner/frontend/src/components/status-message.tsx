export type Notice = { message: string; error?: boolean };

/**
 * Announce an operation result without moving keyboard focus.
 *
 * @param props - Status element ID and optional notice.
 *
 * @returns A live status element.
 */
export function StatusMessage({ id, notice }: { id: string; notice?: Notice }) {
    return <p id={id} role="status" className={notice?.error ? "message error" : "message"}>{notice?.message}</p>;
}
