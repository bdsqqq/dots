import QtQml
QtObject {
    property double start: Date.now()
    function elapsedMs(): int { return Date.now() - start }
    function restartMs(): int { const elapsed = elapsedMs(); start = Date.now(); return elapsed }
}
