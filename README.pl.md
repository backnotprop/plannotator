<p align="center">
  <img src=".github/assets/banner.webp" alt="Plannotator" width="640" />
</p>

<p align="center">
  <a href="README.md">English</a> | Polski
</p>

<p align="center">
  <sub>To tłumaczenie społeczności; angielskie <a href="README.md">README</a> jest zawsze najbardziej aktualne.</sub>
</p>

<p align="center">
  <strong>Wszystko, czego potrzebujesz, by komentować pracę agentów i nie tracić jej z oczu</strong><br/>
  <strong>Inbox Surface • Artifacts • Code Review</strong><br/>
  <sub>Komentuj plany, specyfikacje, Markdown, HTML i inne interaktywne artefakty. Przeglądaj diffy i PR-y. Wysyłaj uwagi do agenta.</sub>
</p>

<p align="center">
  <img src=".github/assets/icons/amp.svg" alt="Amp" title="Amp" height="28" />&nbsp;&nbsp;
  <img src=".github/assets/icons/claude.svg" alt="Claude Code" title="Claude Code" height="28" />&nbsp;&nbsp;
  <img src=".github/assets/icons/codex.png" alt="Codex" title="Codex" height="28" />&nbsp;&nbsp;
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/icons/copilot-dark.svg" />
    <img src=".github/assets/icons/copilot-light.svg" alt="Copilot CLI" title="Copilot CLI" height="28" />
  </picture>&nbsp;&nbsp;
  <img src=".github/assets/icons/droid.png" alt="Droid" title="Droid" height="28" />&nbsp;&nbsp;
  <img src=".github/assets/icons/gemini.png" alt="Gemini CLI" title="Gemini CLI" height="28" />&nbsp;&nbsp;
  <img src=".github/assets/icons/kiro.svg" alt="Kiro" title="Kiro" height="28" />&nbsp;&nbsp;
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/icons/opencode-dark.svg" />
    <img src=".github/assets/icons/opencode-light.svg" alt="OpenCode" title="OpenCode" height="28" />
  </picture>&nbsp;&nbsp;
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/icons/pi-dark.svg" />
    <img src=".github/assets/icons/pi-light.svg" alt="Pi" title="Pi" height="28" />
  </picture>
</p>

<p align="center">
  <a href="#plannotator-inbox">Plannotator Inbox</a> · <a href="https://plannotator.ai/">Oficjalna strona</a> · <a href="https://plannotator.ai/code-review">Code Review</a> · <a href="https://github.com/plannotator/effective-html">Visual HTML Skills</a> · <a href="#herdr-annotate-plannotator-w-terminalu">Herdr Annotate</a> · <a href="https://www.youtube.com/watch?v=a_AT7cEN_9I">(Legacy) Plan Mode</a>
</p>

# Plannotator

**⭐️ NOWOŚĆ:** [Plannotator Inbox](https://plannotator.ai/inbox/) to brakująca warstwa przeglądu między Tobą a pracą wielu agentów. Pokazuje decyzje, prototypy, warianty, plany i wszystko, czego potrzebujesz, żeby być na bieżąco. Działa ze wszystkimi agentami do kodowania i osobistymi asystentami.

Plannotator to lokalne, przeglądarkowe narzędzie do przeglądania pracy agentów AI do kodowania: Claude Code, Codex, Copilot CLI, Gemini CLI, OpenCode, Kiro, Droid, Amp, DeepSeek Harness, ZCode i Pi. Plannotator Inbox działa też z osobistymi asystentami (Grok Bot, Muse, Hermes, OpenClaw).

**Podłącza się bezpośrednio do agenta** przez pluginy, hooki i komendy. Gdy agent proponuje decyzję, plan lub HTML albo kończy pracę, aplikacja otwiera się w przeglądarce. Zaznaczasz w niej fragmenty, komentujesz i wysyłasz uwagi prosto do agenta, który na nie reaguje.

<table>
<tr>
<td width="40%" valign="middle">

### Przegląd dokumentów, planów i wiadomości agenta

Komentuj plany, specyfikacje, wiadomości i HTML, a potem wyślij uwagi do agenta.

</td>
<td width="60%">

<img src=".github/assets/annotate.webp" alt="Interfejs adnotacji z komentarzami w tekście" width="100%" />

</td>
</tr>
<tr>
<td width="40%" valign="middle">

### Code Review

Przeglądaj zmiany lokalne lub zdalne PR-y. Komentuj diffy i proponuj kod. Twoje komentarze wracają do agenta. Działa z Git, GitButler, Jujutsu (`jj`), Perforce (`p4`), GitHub i GitLab.

Przy dużej zmianie uruchom [guided review](https://plannotator.ai/code-review#guided-review): agent dzieli diff na rozdziały, od najważniejszego.

</td>
<td width="60%">

<img src=".github/assets/review.webp" alt="Code review z drzewem plików i diffem obok siebie" width="100%" />

</td>
</tr>
</table>

## Plannotator Inbox

<p align="center">
  <a href="https://plannotator.ai/inbox/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/inbox-dark.webp" />
      <img src=".github/assets/inbox-light.webp" alt="Plannotator Inbox na komputerze i telefonie: wątki od kilku agentów pogrupowane według tego, czego każdy potrzebuje, pytanie z obrazkami do wyboru otwarte obok listy oraz pytanie z dołączonym wykresem na telefonie" width="720" />
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://plannotator.ai/assets/inbox-film.mp4"><strong>Obejrzyj demo</strong></a> · <a href="https://plannotator.ai/inbox/">Więcej o Inboxie</a> · <a href="https://plannotator.ai/docs/reference/inbox/">Dokumentacja</a>
</p>

Plannotator Inbox to jedno lokalne okno, w którym agenci zostawiają Ci wiadomości, pytania, pliki i guided reviews, a sami pracują dalej. Odpowiadasz na pytanie jednym kliknięciem, komentujesz plik i naciskasz Wyślij, kiedy masz czas. Sesja agenta nie czeka na Ciebie, a Twoja odpowiedź wraca do sesji, która pytała.

```
plannotator inbox
```

Claude Code, Pi i OpenCode łączą się przez pluginy Plannotatora, a Twoje odpowiedzi trafiają do nich jako kolejna tura. Każdy inny agent łączy się przez MCP poleceniem `plannotator inbox mcp`, a `plannotator inbox --help` to przewodnik, który czyta agent.

## Herdr Annotate: Plannotator w terminalu

<p align="center">
  <a href="https://github.com/plannotator/herdr-annotate">
    <img src=".github/assets/herdr-annotate-banner.svg" alt="Herdr Annotate" width="300" align="middle" />
  </a>
  &nbsp;&nbsp;
  <img src=".github/assets/herdr-annotate.png" alt="Plannotator TUI komentujący folder z plikami Markdown w terminalu" width="480" align="middle" />
</p>

[Herdr Annotate](https://github.com/plannotator/herdr-annotate) przenosi przegląd w stylu Plannotatora do terminala: komentujesz tekst w terminalu, przeglądasz całe dokumenty Markdown i odpowiedzi agenta w [Herdr](https://herdr.dev), a uwagi trafiają prosto do agenta jako jego następna wiadomość. Działa z odpowiedziami Claude Code, Codex, Pi, Copilot CLI i Droid. Adnotacje są zapisywane w katalogu danych Plannotatora, więc przeglądy w terminalu i w aplikacji się uzupełniają.

```
herdr plugin install plannotator/herdr-annotate
```

Wolisz osobne narzędzie? [Plannotator TUI](https://github.com/plannotator/plannotator-tui) obsługuje przegląd dokumentów i działa bez Herdr: `brew install plannotator/tap/plannotator-tui`.

## Artefakty HTML, działające strony i guided reviews

<table>
<tr>
<td width="40%" valign="middle">

### Komentowanie artefaktów HTML i działających stron

Komentuj wyrenderowane pliki HTML albo dowolną stronę działającą na Twoim komputerze. Adres lokalny otwiera Twoją aplikację na żywo przez lokalne proxy: komentujesz prawdziwą stronę, a hot reload dalej działa.

`plannotator annotate http://localhost:5173`

</td>
<td width="60%">

<img src=".github/assets/html.webp" alt="Komentowanie wyrenderowanego artefaktu HTML" width="100%" />

</td>
</tr>
<tr>
<td width="40%" valign="middle">

### Guided reviews

W code review naciśnij **Guide** (albo `Cmd/Ctrl+Shift+G`), a agent podzieli diff na rozdziały: najpierw sedno zmiany, potem jej skutki, na końcu kod spinający całość. Każdy rozdział pokazuje krótkie omówienie obok prawdziwego diffu. Komentarze, które tam zostawisz, wracają do agenta razem z resztą przeglądu. [Więcej o guided reviews](https://plannotator.ai/code-review#guided-review)

</td>
<td width="60%">

<img src=".github/assets/guided-review.webp" alt="Rozdział guided review: omówienie zmiany po lewej, diff z możliwością komentowania po prawej" width="100%" />

</td>
</tr>
</table>

---

## Komendy

<sub>W Codexie zamiast komend z ukośnikiem użyj `!plannotator …` (np. `!plannotator review`) albo skilli `$plannotator-*`.</sub>

### Adnotacje

```
/plannotator-annotate README.md                  # Local markdown file
/plannotator-annotate src/                       # Browse and annotate files in a folder
/plannotator-annotate https://docs.rs/…          # Fetch and annotate any URL
/plannotator-annotate report.html --render-html  # Render HTML as-is instead of converting
/plannotator-last                                # Annotate the agent's last message
```

Chcesz wypróbować na realistycznym dokumencie? Skopiuj jako Markdown [szablon dokumentu wymagań produktowych i wypełniony przykład](https://docs.plannotator.ai/templates/product-requirements-document).

### Code review

```
/plannotator-review                    # Review uncommitted changes
/plannotator-review <github-pr-url>    # Review a GitHub pull request
/plannotator-review <gitlab-mr-url>    # Review a GitLab merge request
plannotator review --gitbutler         # Review an active GitButler workspace
plannotator review --patch-file reading.diff # Review a static caller-supplied unified diff
```

Użytkownicy GitButlera mogą przeglądać cały workspace, jeden stack albo jedną warstwę brancha. Zobacz [przewodnik po pracy z GitButlerem](https://docs.plannotator.ai/open-source/workflows/gitbutler).

### Plan mode

Żadna komenda nie jest potrzebna. Plan mode jest podpięty przez hooki każdego narzędzia. Za każdym razem, gdy agent tworzy plan, otwiera się widok przeglądu Markdown.

### CLI

```
plannotator sessions                   # List active Plannotator sessions
plannotator sessions --open 1          # Reopen a session in the browser
plannotator archive                    # Browse saved plan decisions read-only
```

---

## Wbudowane AI

Pytaj AI o wszystko, co przeglądasz, albo uruchamiaj przeglądy AI, które dodają komentarze do diffu.

---

## Udostępnianie

Wyślij plan jako link. Osoba z zespołu go skomentuje, a Ty zaimportujesz jej uwagi dla agenta.

Małe udostępnienia są zapisane w samym linku. Duże są szyfrowane przed wysłaniem i wygasają po 7 dniach. Każdy, kto ma pełny link, może je odczytać. Udostępnianie wyłączysz przez `PLANNOTATOR_SHARE=disabled`. [Jak działa udostępnianie](https://docs.plannotator.ai/open-source/workflows/sharing)

<p align="center">
  <a href="https://plannotator.ai/workspaces">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/workspaces-dark.png" />
      <img src=".github/assets/workspaces-light.png" alt="Plannotator Workspaces: kilka kursorów pracujących we wspólnej przestrzeni" width="720" />
    </picture>
  </a>
</p>

<p align="center">
  Dla zespołów: <a href="https://plannotator.ai/workspaces"><strong>zapisz się na listę oczekujących Workspaces</strong></a>
</p>

---

## Instalacja

Jeden instalator obsługuje prawie każdego agenta. Instaluje binarkę `plannotator`, sam wykrywa zainstalowanych agentów i dla każdego konfiguruje hooki, skille i komendy z ukośnikiem:

```bash
# macOS / Linux / WSL
curl -fsSL https://plannotator.ai/install.sh | bash
```

```powershell
# Windows PowerShell
irm https://plannotator.ai/install.ps1 | iex
```

Instalator pobiera binarkę z GitHub Releases. Pełna instalacja może też łączyć się z GitHubem, żeby ustalić wersję wydania i pobrać pliki agentów, oraz z npm po Pi lub wybrane dodatkowe skille. Przypięcie `--version` pomija tylko ustalanie wersji przez API GitHuba, a nie samo pobieranie wydania. Pełne granice ruchu sieciowego opisuje [polityka prywatności](https://plannotator.ai/privacy).

Chcesz tylko binarkę i nic więcej? Dodaj `--minimal` (albo ustaw `PLANNOTATOR_MINIMAL=1`), żeby zainstalować wyłącznie binarkę `plannotator` w `~/.local/bin`, bez skilli, hooków, komend z ukośnikiem i konfiguracji agentów:

```bash
curl -fsSL https://plannotator.ai/install.sh | bash -s -- --minimal
```

Potem dokończ krok dla swojego agenta:

| Agent | Po instalatorze | Szczegóły |
|---|---|---|
| **Amp** | Skopiuj [`plannotator.ts`](apps/amp-plugin/plannotator.ts) do `~/.config/amp/plugins/`, potem `plugins: reload`. Workflowy są w palecie komend. | [README](apps/amp-plugin/README.md) |
| **Claude Code** | `/plugin marketplace add backnotprop/plannotator`, potem `/plugin install plannotator@plannotator`. Zrestartuj Claude Code. | [README](apps/hook/README.md) |
| **Codex** | Nic. Przegląd planów włącza się sam przez eksperymentalny hook `Stop` Codexa (macOS/Linux/WSL; w natywnym Windowsie hooki Codexa są eksperymentalne i instalator wypisuje kroki ręcznej konfiguracji). W zestawie skille `$plannotator-review`, `$plannotator-annotate` i `$plannotator-last`. | [README](apps/codex/README.md) |
| **Copilot CLI** | `/plugin marketplace add backnotprop/plannotator`, potem `/plugin install plannotator-copilot@plannotator`. Zrestartuj. Przegląd planów działa w plan mode (`Shift+Tab`). | [README](apps/copilot/README.md) |
| **DeepSeek Harness** | Dodaj `@plannotator/dsh` na stronie Plugins w DSH albo uruchom `dsh plugin --profile <profile> add @plannotator/dsh`. Przegląd planu otwiera się przy `exit_plan_mode`. Plugin dodaje `/plannotator-review`, `/plannotator-annotate` i `/plannotator-last`, które otwierają się bez blokowania sesji. | [README](apps/dsh-plugin/README.md) |
| **Droid** | `droid plugin marketplace add https://github.com/backnotprop/plannotator`, potem `droid plugin install plannotator@plannotator`. Tylko komendy, na razie bez przechwytywania planów. | [README](apps/droid-plugin/README.md) |
| **Gemini CLI** | Nic. Hook, polityka i komendy z ukośnikiem konfigurują się same. Wymaga Gemini CLI 0.36.0 lub nowszego. | [README](apps/gemini/README.md) |
| **Kiro CLI** | Nic. Skille i przykładowy agent instalują się same. Wypróbuj `kiro-cli chat --agent plannotator`. | [README](apps/kiro-cli/README.md) |
| **OpenCode** | Dodaj `"plugin": ["@plannotator/opencode@latest"]` do `opencode.json`. Zrestartuj OpenCode. | [README](apps/opencode-plugin/README.md) |
| **Pi** | Pomiń instalator. Wystarczy `pi install npm:@plannotator/pi-extension`. Uruchom Pi z `--plan` albo przełączaj przez `/plannotator-plan-mode`. | [README](apps/pi-extension/README.md) |
| **T3 Code** | Dla wątków Claude w T3: uruchom `plannotator t3 --help` i wykonaj jego dwa kroki (jednorazowe logowanie do T3, dodanie wpisu MCP `--t3`). Odpowiedzi z Inboxa trafią wtedy do wątku jako nowe tury. Wątki Codexa w T3 też je dostają, gdy T3 działa na tym samym komputerze, bez dodatkowej konfiguracji. | [README](packages/t3-code/README.md) |
| **ZCode** | Nic. Instalator zapisuje w `~/.zcode` komendy, cztery hooki (przegląd planu, kontekst planowania, przypomnienie przy kompaktowaniu, cache Stop) i serwer MCP Inboxa. ZCode Desktop i CLI. | [README](apps/zcode/README.md) |

**Aktualizacja:** uruchom instalator ponownie, żeby zaktualizować binarkę i komendy z ukośnikiem. Zaktualizuje też zainstalowany plugin Claude Code, jeśli polecenie `claude` jest w PATH (wyłączysz to przez `--skip-claude-plugin`). W przeciwnym razie uruchom `claude plugin marketplace update plannotator`, potem `claude plugin update plannotator@plannotator` i zrestartuj Claude Code (samo odświeżenie marketplace nie aktualizuje pluginu). Pi: `pi update --extensions` (zwykłe `pi update` aktualizuje tylko Pi).

W Claude Code 2.1.287 lub nowszym przegląd planu, code review i adnotacje nie każą Claude'owi czekać: Claude kończy turę, a Twoja decyzja przychodzi później jako wiadomość. Ustaw `PLANNOTATOR_CLAUDE_MOD=0`, żeby wrócić do klasycznego trybu.

Pełne instrukcje krok po kroku są w [dokumentacji instalacji](https://docs.plannotator.ai/open-source/start/installation).

### Odinstalowanie

Bezpieczna domyślna opcja usuwa rozpoznane komponenty zainstalowane przez
Plannotatora i zachowuje Twoje lokalne plany, historię, szkice, przewodniki i ustawienia:

```bash
plannotator uninstall
```

Użyj `--purge`, żeby usunąć także znane lokalne dane Plannotatora:

```bash
plannotator uninstall --purge
```

<details>
<summary>Co odinstalowanie usuwa, co zachowuje i kiedy się zatrzymuje</summary>

Purge wymaga wpisania `purge` w odpowiedzi na pytanie i wyjaśnia, że dane są
tylko lokalne: nie są przechowywane na serwerze Plannotatora i nie da się ich odzyskać.
Do automatyzacji podaj `--yes` (albo `-y`); bez tej flagi usuwanie bez interakcji
nie ruszy. Użyj `--dry-run`, żeby zobaczyć rozpoznane zmiany bez ich wykonywania.
Integracje z narzędziami są zawsze częścią odinstalowania. Jeśli uszkodzone lub
niedostępne narzędzie uniemożliwia bezpieczne sprzątanie, polecenie wskazuje
blokujący menedżer pluginów lub konfigurację, podaje dokładne instrukcje ręcznego
sprzątania i zatrzymuje się przed usunięciem binarki. Dokończ to sprzątanie i uruchom
odinstalowanie ponownie.
Binarka zostaje też, gdy nie da się odczytać pliku konfiguracji agenta (także innego
narzędzia) albo gdy hook, którego Plannotator nie instalował, nadal go uruchamia.
Komunikat błędu podaje plik, narzędzie i co zrobić. Wpis `plannotator-inbox`
dodany przez Ciebie albo plugin Claude Code lub Droid zainstalowany dla jednego projektu
jest wymieniony razem ze sposobem usunięcia i nie blokuje usunięcia binarki.
Te mechanizmy sprawiają, że zwykłe potwierdzenie domyślnie oznacza „nie”, nieodwracalny
wynik wymaga mocniejszego, jawnego słowa, a menedżery pakietów i skrypty nadal mają
zwykłą flagę do pracy bez interakcji.

Polecenie obejmuje typowe lokalizacje binarki w macOS, Linuksie, WSL i Windowsie;
zarządzany sidecar `sem`; skille, komendy, hooki, polityki i cache instalatora oraz
rozpoznawalne pliki Amp/Kiro; a także wykryte instalacje Claude Code, Copilot CLI,
Droid, Pi, ZCode i VS Code, przez ich CLI lub pliki konfiguracji. Współdzielone ustawienia JSONC
są edytowane punktowo, a zmiany w ścisłym JSON zachowują wcięcia, zakończenia linii
i końcowy znak nowej linii pliku. Własne
lub nierozpoznane pliki, osobno zainstalowane opcjonalne skille, integracje lokalne
dla projektu, zewnętrzne miejsca zapisu planów i nieprawidłowe konfiguracje są zachowywane
(uszkodzona konfiguracja narzędzia to bezpieczny błąd). Jeśli sprzątanie zgłosi błąd,
CLI pozostaje dostępne do bezpiecznej ponownej próby, a jego wpis w PATH w Windowsie
jest zachowywany lub przywracany, gdy to możliwe. Jeśli samo przywrócenie PATH się nie uda,
komunikat podaje pełną ścieżkę CLI do ponownej próby i prosi o ręczną naprawę PATH.
Ze względów bezpieczeństwa purge odmawia usunięcia katalogów głównych systemu plików,
katalogu domowego, wspólnego katalogu tymczasowego, katalogów danych będących dowiązaniami
symbolicznymi i ścieżek danych, które nie są katalogami.
Istniejące ścieżki są porównywane według tożsamości w systemie plików, więc aliasy
różniące się wielkością liter, dowiązania symboliczne, twarde dowiązania i bind mounty
nie obejdą sprawdzeń katalogu głównego, domowego i nadrzędnych.
Ta tożsamość i każde zabezpieczenie zawierania są sprawdzane ponownie po zakończeniu
poleceń narzędzi, tuż przed synchronicznym blokiem usuwania danych; podmieniony
katalog danych jest odrzucany bez dotykania ani starych, ani nowych danych.
Jeśli Twój katalog danych jest dowiązaniem symbolicznym, ustaw `PLANNOTATOR_DATA_DIR`
na jego rzeczywistą ścieżkę i spróbuj ponownie.

</details>

Jeśli masz tylko samodzielne rozszerzenie Pi, bez CLI `plannotator`,
użyj `pi remove npm:@plannotator/pi-extension`.

<details>
<summary>Claude Code: ręczna konfiguracja hooka (bez systemu pluginów)</summary>

Dodaj do `~/.claude/settings.json`:

```json
{
  "hooks": {
    "PermissionRequest": [
      {
        "matcher": "ExitPlanMode",
        "hooks": [
          {
            "type": "command",
            "command": "plannotator",
            "timeout": 345600
          }
        ]
      }
    ]
  }
}
```

</details>

<details>
<summary>Przypięcie konkretnej wersji</summary>

```bash
curl -fsSL https://plannotator.ai/install.sh | bash -s -- --version vX.Y.Z
```

```powershell
& ([scriptblock]::Create((irm https://plannotator.ai/install.ps1))) -Version vX.Y.Z
```

</details>

### Wypróbuj

Najszybciej zobaczysz, co robi Plannotator, wywołując go samodzielnie, od razu, z poziomu agenta:

```
/plannotator-last                   # annotate the agent's last reply
/plannotator-review                 # review your current diff, PR-style
/plannotator-annotate report.html   # annotate any file, folder, or URL
```

(Komendy z ukośnikiem w większości agentów; skille `$plannotator-*` w Codexie, paleta komend w Amp.)

Przegląd planu nie wymaga żadnej komendy. Gdy agent następnym razem zaproponuje plan, otworzy się on sam w przeglądarce.

---

## Jak to działa

### Przegląd planu

```
Agent calls ExitPlanMode
  -> PermissionRequest hook fires
  -> Local server reads plan from hook input
  -> Browser opens with review UI
  -> You annotate and approve/deny
  -> Approve: agent proceeds
  -> Deny: structured feedback sent to agent
  -> Agent revises, plan diff shows what changed
```

### Code review

```
You run /plannotator-review
  -> git diff captures changes (or PR fetched by URL)
  -> Browser opens with diff viewer
  -> Annotate lines, stage/unstage files
  -> Send feedback: returned to agent session
  -> Approve: "LGTM" sent
```

---

## Integracje

**VS Code**: otwieraj plany w kartach edytora, oglądaj diffy w tekście, dodawaj adnotacje z marginesu edytora. Instalacja z [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=backnotprop.plannotator-webview).

**Obsidian**: automatyczny zapis zatwierdzonych planów w vaulcie, z frontmatterem YAML, tagami z tytułu planu i backlinkami do grafu powiązań. Konfiguracja w panelu Settings Plannotatora.

**Bear**: zapis planów jako notatek Bear z zagnieżdżonymi tagami i metadanymi projektu.

**Notion**: zapis planów jako podstron Markdown pod wspólną stroną Notion. Ustaw `NOTION_TOKEN` w środowisku, które uruchamia Plannotatora, a potem wskaż stronę nadrzędną w Settings.

**GitHub / GitLab**: podaj dowolny adres PR lub MR do `/plannotator-review` i przeglądaj go w pełnym widoku diffu, z adnotacjami i drzewem plików.

---

## Zdalnie / SSH / devcontainer

Plannotator sam wykrywa sesje SSH i przełącza się na stały port `19432`. Dla innego portu albo w devcontainerze lub Dockerze:

```bash
export PLANNOTATOR_REMOTE=1
export PLANNOTATOR_PORT=9999  # forward this port
```

Devcontainery VS Code przekierowują port automatycznie (sprawdź kartę Ports). Przy zwykłym SSH dodaj to do `~/.ssh/config`, z wartością `PLANNOTATOR_PORT`, jeśli ją ustawiłeś:

```
Host your-server
    LocalForward 19432 localhost:19432
```

W trybie zdalnym serwer nasłuchuje na wszystkich interfejsach (`0.0.0.0`) bez logowania, więc każdy, kto dotrze do portu, może z niego korzystać, nawet gdy używasz tunelu SSH. Nie otwieraj tego portu dla sieci, którym nie ufasz.

---

## Bezpieczeństwo

Każda wydana binarka ma plik z sumą SHA256. Atestacje [SLSA provenance](https://slsa.dev/) są dostępne od wersji v0.17.2. Obecny workflow wydań dołącza też SBOM w formacie CycloneDX JSON, sprawdza go świeżą bazą Grype, zanim cokolwiek zostanie zatestowane lub opublikowane, i tworzy atestację SBOM GitHub/Sigstore dla wydanych binarek i paczek npm.

SBOM jest celowo oznaczony jako inwentarz Syft całego wydania, obejmujący zablokowane wejścia builda i zależności monorepo. Nie jest to dokładny inwentarz środowiska uruchomieniowego każdej binarki: samodzielne pliki wykonywalne Bun nie udostępniają Syftowi metadanych dołączonych paczek JavaScript. Oficjalna [dokumentacja instalacji i weryfikacji](https://docs.plannotator.ai/open-source/start/installation#pin-or-verify-a-release) opisuje dotychczasową ścieżkę instalatora; dokładne nowe polecenia SBOM są poniżej i muszą zostać przeniesione na tę stronę Mintlify przed pierwszym wydaniem z SBOM.

Bramka wydania odrzuca dopasowania zignorowane po stronie skanera, a przy ocenie CISA KEV i krytycznych błędów z dostępną poprawką ostrożnie traktuje nieznane zastosowanie jako środowisko uruchomieniowe. Jej jawna konfiguracja Grype, pełne wyniki JSON, stan bazy i decyzja polityki repozytorium pozostają dostępne jako dowody w workflow.

Żeby bezpośrednio zweryfikować wydaną binarkę Linux x64, jej dotychczasowe provenance i nowe dowody SBOM:

```bash
tag=vX.Y.Z
version="${tag#v}"
mkdir -p /tmp/plannotator-release-verify
gh release download "$tag" --repo backnotprop/plannotator \
  --pattern 'plannotator-linux-x64*' \
  --pattern "plannotator-${version}-release-sbom.cdx.json*" \
  --dir /tmp/plannotator-release-verify

(cd /tmp/plannotator-release-verify && sha256sum --check plannotator-linux-x64.sha256)
(cd /tmp/plannotator-release-verify && sha256sum --check "plannotator-${version}-release-sbom.cdx.json.sha256")

gh attestation verify /tmp/plannotator-release-verify/plannotator-linux-x64 \
  --repo backnotprop/plannotator --source-ref "refs/tags/$tag" \
  --signer-workflow backnotprop/plannotator/.github/workflows/release.yml \
  --predicate-type https://slsa.dev/provenance/v1

gh attestation verify /tmp/plannotator-release-verify/plannotator-linux-x64 \
  --repo backnotprop/plannotator --source-ref "refs/tags/$tag" \
  --signer-workflow backnotprop/plannotator/.github/workflows/release.yml \
  --predicate-type https://cyclonedx.org/bom
```

To dwa osobne twierdzenia o tym samym skrócie artefaktu: provenance wskazuje, kto, z jakiego źródła i jakim workflow go zbudował, a predykat CycloneDX opisuje inwentarz całego wydania. Instrukcja wydania dodatkowo normalizuje pobrany SBOM i zatestowany predykat przez `jq -S` i porównuje je ze sobą.

Weryfikacja przy instalacji:

```bash
curl -fsSL https://plannotator.ai/install.sh | bash -s -- --verify-attestation
```

Wymaga CLI `gh`, ale bez logowania: instalator pobiera pakiet atestacji z publicznego API atestacji GitHuba i weryfikuje go przez `gh attestation verify --bundle` (do wyodrębnienia potrzebny jest node, python3 lub jq w PATH; zapasową drogą jest uwierzytelnione pobieranie przez gh). Można to też ustawić na stałe w `~/.plannotator/config.json`:

```json
{ "verifyAttestation": true }
```

Weryfikacja w instalatorze pozostaje opcjonalna i sprawdza SLSA build provenance; zwykła instalacja nie wymaga `gh`. Szczegóły w [oficjalnej dokumentacji instalacji](https://docs.plannotator.ai/open-source/start/installation#pin-or-verify-a-release).

---

## Konfiguracja

Ustawienia są zapisywane w ciasteczkach (nie w localStorage), bo każde wywołanie hooka działa na losowym porcie. Opcje możesz też ustawić przez zmienne środowiskowe albo w `~/.plannotator/config.json`.

### Opcjonalne sterowanie w stylu Vim

Widoki planu i adnotacji mają domyślnie wyłączony profil **Vim controls** w
**Settings → Vim**. Po włączeniu ustaw fokus na dokumencie i używaj `j` / `k`,
żeby przechodzić o jeden wyrenderowany blok. Gdy `l` zawęzi wybór do poziomu semantycznego,
`j` / `k` przechodzą między sąsiednimi wierszami, komórkami lub elementami w tekście; `h` wraca
do obejmującego elementu. Zawężenie poza najgłębszy element przechodzi do tekstu. `v`
zaczyna zaznaczanie znakowe w trybie Visual, a
`V` zaznacza całe bloki. `Space` otwiera zwykły pasek adnotacji; `c`,
`d`, `m` i `t` wybierają akcje komentarza, przekreślenia, oznaczenia i etykiety. Ten sam
graf elementów semantycznych steruje wskazywaniem Pinpoint myszą i nawigacją klawiaturą. Naciśnij
`?` w dokumencie, żeby zobaczyć ściągę klawiszy dla bieżącego kontekstu. Pola tekstowe, okna dialogowe,
edytory, `Tab` i wszystkie interakcje myszą działają po staremu.
Dokument sam dostaje fokus, gdy nic innego na stronie go nie ma;
naciśnij `Escape` w elementach interfejsu aplikacji, żeby do niego wrócić bez klikania.
Pod Vim controls jest dodatkowy, domyślnie wyłączony przełącznik **Vim HUD**.
Używa stylu z demo produktu dla celownika wskazującego bieżący element i kontekstu nawigacji.
Jego **Key panel** w prawym dolnym rogu można ukryć niezależnie, a celownik
dalej działa; `?` nadal otwiera pełną mapę klawiszy na żądanie. Panel
pokazuje ostatnio obsłużone klawisze, bieżącą fazę (blok, linia, słowo, Visual) i
znaczenie komendy, nie przechwytując tekstu wpisywanego w komentarzach ani innych
kontrolkach.
Szczegóły zasad interakcji i architektury implementacji: [Vim controls](docs/vim-controls.md).

| Zmienna | Opis |
|---|---|
| `PLANNOTATOR_REMOTE` | `1`/`true` dla trybu zdalnego, `0`/`false` dla lokalnego, nieustawiona dla automatycznego wykrywania SSH |
| `PLANNOTATOR_PORT` | Stały port (domyślnie losowy lokalnie, `19432` zdalnie) |
| `PLANNOTATOR_BROWSER` | Własna przeglądarka do otwierania planów. `none` (także `false`, `0`, `off`, `no`, `true`, `1`, `:`) nie otwiera żadnej przeglądarki; adres sesji jest zawsze wypisywany. |
| `PLANNOTATOR_PRESENTER` | Zewnętrzny program prezentujący (np. z [pluginu Herdr](https://github.com/plannotator/herdr-plannotator)), który pokazuje sesje we własnym oknie zamiast w przeglądarce i zamyka je, gdy się kończą. To samo co klucz `presenter` w `~/.plannotator/config.json`. Gdy prezenter zawiedzie, używana jest przeglądarka. |
| `PLANNOTATOR_AI` | `disabled` wyłącza Ask AI, Review Agents i Guided Review |
| `PLANNOTATOR_SHARE` | `disabled` wyłącza udostępnianie przez adres URL |
| `PLANNOTATOR_SHARE_URL` | Własny bazowy adres linków udostępniania (portal hostowany samodzielnie) |
| `PLANNOTATOR_PASTE_URL` | Bazowy adres API usługi paste |
| `PLANNOTATOR_ORIGIN` | Wymusza rozpoznanie agenta: `claude-code`, `amp`, `droid`, `opencode`, `codex`, `copilot-cli`, `gemini-cli`, `kiro-cli`, `pi`, `oh-my-pi`, `mistral-vibe`, `qwen-code`, `dsh`, `zcode`, `antigravity` |
| `PLANNOTATOR_JINA` | `0`/`false` wyłącza Jina Reader przy komentowaniu adresów URL |
| `JINA_API_KEY` | Klucz API Jina Reader dla wyższych limitów |
| `PLANNOTATOR_DATA_DIR` | Katalog bazowy plików zarządzanych przez Plannotatora (plany, historia, szkice, `config.json`). Domyślnie `~/.plannotator`; jeśli ten katalog nie istnieje, a `$XDG_DATA_HOME` wskazuje ścieżkę bezwzględną, używany jest `$XDG_DATA_HOME/plannotator` (także wtedy, gdy `~/.plannotator` nie ma danych Plannotatora, a folder XDG je ma). `plannotator data-dir` wypisuje używany folder |

Pliki zarządzane przez Plannotatora domyślnie leżą w `~/.plannotator`. Część preferencji interfejsu jest zapisywana w funkcjonalnych ciasteczkach przeglądarki. Żeby przenieść pliki (np. dla katalogu domowego zgodnego z XDG):

```bash
export PLANNOTATOR_DATA_DIR=~/.local/share/plannotator
```

---

## Rozwój

Do budowania ze źródeł używaj Buna, żeby zostały nałożone poprawki zależności z repozytorium.
Niepoprawiona zależność drzewa plików może zostawić pustą stronę Code Review.

```bash
bun install --frozen-lockfile

bun run dev:hook       # Plan review server
bun run dev:review     # Code review editor
bun run dev:marketing  # Marketing site (plannotator.ai)
bun run dev:vscode     # VS Code extension (watch mode)
```

### Build

```bash
bun run build          # Main targets (hook + opencode + dsh)
bun run build:hook     # Single-file HTML for the hook server
bun run build:review   # Code review editor
bun run build:opencode # OpenCode plugin
bun run build:dsh      # DeepSeek Harness plugin
bun run build:vscode   # VS Code extension
```

Kolejność buildów ma znaczenie. Build hooka kopiuje gotowy HTML z `apps/review/dist/`. Jeśli zmieniasz kod UI w `packages/ui/`, `packages/editor/` lub `packages/review-editor/`, najpierw przebuduj aplikację review:

```bash
bun run --cwd apps/review build && bun run build:hook
```

Lokalne testowanie pluginu:

```bash
claude --plugin-dir ./apps/hook
```

Pełny build binarki:

```bash
bun run --cwd apps/review build && bun run build:hook && \
  bun build apps/hook/server/index.ts --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
  --no-compile-autoload-tsconfig --no-compile-autoload-package-json --outfile ~/.local/bin/plannotator
```


---

## Licencja

Copyright 2025-2026 backnotprop

Podwójna licencja: [Apache 2.0](LICENSE-APACHE) lub [MIT](LICENSE-MIT), do wyboru.

Wkład w projekt jest objęty tą samą podwójną licencją, chyba że wyraźnie zaznaczysz inaczej.
