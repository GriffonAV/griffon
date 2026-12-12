### **React Naming Conventions Cheat Sheet**

#### **Components**

- **PascalCase** for component names and filenames:

  ```jsx
  // Good
  function UserProfile() { ... }
  // File: UserProfile.jsx

  // Bad
  function userProfile() { ... }
  // File: userprofile.jsx
  ```

#### **Higher-Order Components (HOCs)**

- Prefix with `with`:
  ```jsx
  function withAuth(Component) { ... }
  ```

#### **Custom Hooks**

- Prefix with `use`:
  ```jsx
  function useFormInput(initialValue) { ... }
  ```

#### **Props**

- **Descriptive names**:
  ```jsx
  <UserProfile userId={123} isAdmin={true} />
  ```
- **Boolean props**: Use `is`, `has`, or `should`:
  ```jsx
  <Button isDisabled={true} />
  ```
- **Event handlers**: Prefix with `on`:
  ```jsx
  <Button onClick={handleClick} />
  ```

#### **State**

- **Descriptive names**:
  ```jsx
  const [isLoading, setIsLoading] = useState(false);
  ```
- **State updaters**: Use `setX` pattern:
  ```jsx
  const [count, setCount] = useState(0);
  ```

#### **Event Handlers**

- Prefix with `handle`:
  ```jsx
  function handleSubmit() { ... }
  ```

#### **CSS & Styling**

- **Styled Components**: Use descriptive names:
  ```jsx
  const ButtonContainer = styled.div`...`;
  ```
- **CSS Modules**: Use kebab-case:
  ```css
  /* styles.module.css */
  .button-primary { ... }
  ```

#### **Folders**

Group files by feature, and keep tests next to the code they test:

```
src/
  manifest/          the plugin UI engine: everything that turns a TOML manifest into a page
    elements/        generic elements any plugin can use (GriffonText, GriffonTable, ...)
    renderer/        element and section renderers, runtime context, manifest issues
    engine/          store hook, interaction steps, templates, conditions, validation
    types.ts         manifest and generic element types
  plugins/           UI used only by first-party plugins
    cleaner/  nmap/  scanner/
    types.ts         their element types
  components/        application UI
    daemon/  layout/  settings/
    ui/              shadcn/ui primitives, kept flat
  pages/  bindings/  providers/  services/  hooks/
  lib/               small app-wide helpers only
```

- A plugin-specific component goes in `plugins/<plugin>/`, never in `manifest/elements/`.
- Files imported by the Node unit tests (`npm test`) use relative imports; Node does not
  resolve the `@/` alias.

#### **Constants & Enums**

- **Constants**: `SCREAMING_SNAKE_CASE`:
  ```js
  const API_BASE_URL = "https://api.example.com";
  ```
- **Enums**: PascalCase for objects, `SCREAMING_SNAKE_CASE` for properties:
  ```js
  const UserRoles = { ADMIN: "admin", EDITOR: "editor" };
  ```

#### **Functions**

- **Descriptive and context-specific**:
  ```js
  function fetchUserData() { ... }
  ```
