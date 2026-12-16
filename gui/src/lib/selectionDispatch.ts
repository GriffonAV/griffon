export async function dispatchSelections<T>(
  selections: T[],
  dispatch: (selection: T) => void | Promise<unknown>,
): Promise<void> {
  for (const selection of selections) {
    await dispatch(selection);
  }
}
