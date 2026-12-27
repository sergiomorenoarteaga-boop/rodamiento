# Changelog

## [2.1.0] - 2026-12-27
### Added
- Máquina con varios rodamientos (modelo y relación de velocidad de cada uno).
- Grabación de 15 s a 2 min por punto de medida, análisis completo de lo grabado y descarga en WAV.
- Informe imprimible (HTML/PDF): estado por rodamiento, dudas por frecuencias coincidentes, gráficas y recomendaciones.

## [2.0.0] - 2026-12-27
### Added
- Selector de micrófono (interno/externo), ganancia, medidor y aviso de saturación.
- Espectro en vivo, espectrograma, envolvente y onda, con marcadores de fallo.
- Detección de RPM mejorada (armónicos) y diagnóstico por envolvente.
- Simulador (modo Demo), PWA instalable, diseño para móvil.
### Changed
- Base de datos: 97 modelos (22 nuevos). Frecuencias recalculadas con la geometría (antes eran una tabla por número de bolas). Cada modelo marca si su geometría es de referencia o estimada.
- Código separado en index.html, style.css, dsp.js y app.js.

# CHANGELOG

## [1.0.0] - 2026-04-17
### Added
- Real-time analysis feature for monitoring bearing performance.
- RPM detection functionality for accurate speed calculations.
- Comprehensive bearing database for user reference.
- Technical specifications detailing capabilities and performance metrics.
