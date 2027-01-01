use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum FlagState {
    None,
    Pick,
    Reject,
}

impl Default for FlagState {
    fn default() -> Self {
        Self::None
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ColorLabel {
    None,
    Red,
    Yellow,
    Green,
    Blue,
    Purple,
}

impl Default for ColorLabel {
    fn default() -> Self {
        Self::None
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Default)]
pub struct HslChannel {
    pub h: f32,
    pub s: f32,
    pub l: f32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Default)]
pub struct ColorWheel {
    pub hue: f32,
    pub sat: f32,
    pub lum: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToneCurves {
    pub rgb: Vec<[f32; 2]>,
    pub red: Vec<[f32; 2]>,
    pub green: Vec<[f32; 2]>,
    pub blue: Vec<[f32; 2]>,
}

impl Default for ToneCurves {
    fn default() -> Self {
        Self {
            rgb: vec![[0.0, 0.0], [1.0, 1.0]],
            red: vec![[0.0, 0.0], [1.0, 1.0]],
            green: vec![[0.0, 0.0], [1.0, 1.0]],
            blue: vec![[0.0, 0.0], [1.0, 1.0]],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalAdjustments {
    #[serde(default)]
    pub exposure: f32,
    #[serde(default)]
    pub contrast: f32,
    #[serde(default)]
    pub highlights: f32,
    #[serde(default)]
    pub shadows: f32,
    #[serde(default)]
    pub temperature: f32,
    #[serde(default)]
    pub tint: f32,
    #[serde(default)]
    pub saturation: f32,
    #[serde(default)]
    pub clarity: f32,
    #[serde(default)]
    pub dehaze: f32,
    #[serde(default)]
    pub sharpness: f32,
    #[serde(default)]
    pub denoise: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrushPoint {
    pub x: f32,
    pub y: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrushStroke {
    pub points: Vec<BrushPoint>,
    pub radius: f32,
    pub feather: f32,
    pub flow: f32,
    pub erase: bool,
    #[serde(default)]
    pub auto_mask: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SamPoint {
    pub x: f32,
    pub y: f32,
    pub positive: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MaskBlendOp {
    Add,
    Subtract,
    Intersect,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MaskShape {
    Linear {
        x0: f32,
        y0: f32,
        x1: f32,
        y1: f32,
    },
    Radial {
        cx: f32,
        cy: f32,
        rx: f32,
        ry: f32,
        rotation: f32,
        feather: f32,
        invert: bool,
    },
    Brush {
        strokes: Vec<BrushStroke>,
    },
    Luminosity {
        min: f32,
        max: f32,
        feather: f32,
    },
    ColorRange {
        #[serde(rename = "targetHue")]
        target_hue: f32,
        #[serde(rename = "targetSat")]
        target_sat: f32,
        #[serde(rename = "hueRange")]
        hue_range: f32,
        #[serde(rename = "satMin")]
        sat_min: f32,
        feather: f32,
    },
    Lighting {
        lx: f32,
        ly: f32,
        spread: f32,
        ambient: f32,
        softness: f32,
        edge: f32,
    },
    AiMask {
        #[serde(rename = "aiKind")]
        ai_kind: String,
        #[serde(rename = "maskId")]
        mask_id: String,
        feather: f32,
        expand: f32,
        #[serde(default)]
        points: Option<Vec<SamPoint>>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MaskComponent {
    pub id: String,
    pub op: MaskBlendOp,
    pub shape: MaskShape,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MaskLayer {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub invert: bool,
    pub opacity: f32,
    pub components: Vec<MaskComponent>,
    pub adjustments: LocalAdjustments,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub state: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealSpot {
    pub id: String,
    pub dst_x: f32,
    pub dst_y: f32,
    pub src_x: f32,
    pub src_y: f32,
    pub radius: f32,
    pub feather: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CropTransform {
    #[serde(default)]
    pub x: f32,
    #[serde(default)]
    pub y: f32,
    #[serde(default = "default_one")]
    pub w: f32,
    #[serde(default = "default_one")]
    pub h: f32,
    #[serde(default)]
    pub straighten: f32,
    #[serde(default)]
    pub rotate90: i32,
    #[serde(default)]
    pub flip_h: bool,
    #[serde(default)]
    pub flip_v: bool,
    #[serde(default)]
    pub perspective_v: f32,
    #[serde(default)]
    pub perspective_h: f32,
}

fn default_true() -> bool {
    true
}
fn default_one() -> f32 {
    1.0
}
fn default_version() -> u32 {
    1
}
fn default_fifty() -> f32 {
    50.0
}
fn default_fifty_five() -> f32 {
    55.0
}
fn default_twenty() -> f32 {
    20.0
}
fn default_twenty_five() -> f32 {
    25.0
}
fn default_thirty_five() -> f32 {
    35.0
}
fn default_eighty() -> f32 {
    80.0
}
fn default_eighty_five() -> f32 {
    85.0
}
fn default_ai_denoise_model() -> String {
    "scunet_psnr".to_string()
}

impl Default for CropTransform {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            w: 1.0,
            h: 1.0,
            straighten: 0.0,
            rotate90: 0,
            flip_h: false,
            flip_v: false,
            perspective_v: 0.0,
            perspective_h: 0.0,
        }
    }
}

fn default_hsl() -> HashMap<String, HslChannel> {
    let mut m = HashMap::new();
    for k in [
        "red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta",
    ] {
        m.insert(k.to_string(), HslChannel::default());
    }
    m
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditRecipe {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub rating: u8,
    #[serde(default)]
    pub flag: FlagState,
    #[serde(default)]
    pub color_label: ColorLabel,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub copy_name: Option<String>,

    #[serde(default)]
    pub temperature: f32,
    #[serde(default)]
    pub tint: f32,
    #[serde(default)]
    pub exposure: f32,
    #[serde(default)]
    pub contrast: f32,
    #[serde(default)]
    pub highlights: f32,
    #[serde(default)]
    pub shadows: f32,
    #[serde(default)]
    pub whites: f32,
    #[serde(default)]
    pub blacks: f32,
    #[serde(default)]
    pub brilliance: f32,
    #[serde(default = "default_true")]
    pub auto_match_enabled: bool,
    #[serde(default = "default_eighty_five")]
    pub auto_match_strength: f32,

    #[serde(default)]
    pub texture: f32,
    #[serde(default)]
    pub clarity: f32,
    #[serde(default)]
    pub dehaze: f32,
    #[serde(default)]
    pub vibrance: f32,
    #[serde(default)]
    pub saturation: f32,

    #[serde(default)]
    pub curves: ToneCurves,
    #[serde(default = "default_hsl")]
    pub hsl: HashMap<String, HslChannel>,

    #[serde(default)]
    pub grading_shadows: ColorWheel,
    #[serde(default)]
    pub grading_midtones: ColorWheel,
    #[serde(default)]
    pub grading_highlights: ColorWheel,
    #[serde(default = "default_fifty")]
    pub grading_blending: f32,
    #[serde(default)]
    pub grading_balance: f32,

    #[serde(default)]
    pub sharpen_amount: f32,
    #[serde(default = "default_one")]
    pub sharpen_radius: f32,
    #[serde(default = "default_twenty")]
    pub sharpen_masking: f32,
    #[serde(default)]
    pub denoise_luma: f32,
    #[serde(default)]
    pub denoise_color: f32,
    #[serde(default = "default_fifty")]
    pub denoise_detail: f32,
    #[serde(default)]
    pub ai_denoise_enabled: bool,
    #[serde(default = "default_ai_denoise_model")]
    pub ai_denoise_model: String,
    #[serde(default = "default_eighty")]
    pub ai_denoise_strength: f32,
    #[serde(default = "default_thirty_five")]
    pub ai_denoise_detail: f32,

    #[serde(default)]
    pub bw_enabled: bool,
    #[serde(default)]
    pub dynamic_contrast: f32,
    #[serde(default)]
    pub glow_amount: f32,
    #[serde(default = "default_thirty_five")]
    pub glow_radius: f32,
    #[serde(default)]
    pub vignette_amount: f32,
    #[serde(default = "default_fifty")]
    pub vignette_midpoint: f32,
    #[serde(default)]
    pub vignette_roundness: f32,
    #[serde(default = "default_fifty_five")]
    pub vignette_feather: f32,
    #[serde(default)]
    pub grain_amount: f32,
    #[serde(default = "default_twenty_five")]
    pub grain_size: f32,
    #[serde(default = "default_fifty")]
    pub grain_roughness: f32,

    #[serde(default)]
    pub crop: CropTransform,
    // Optical Lens Corrections
    #[serde(default)]
    pub lens_distortion: f32, // -100..100 (barrel / pincushion)
    #[serde(default)]
    pub ca_red_cyan: f32, // -100..100 (lateral chromatic aberration R/C)
    #[serde(default)]
    pub ca_blue_yellow: f32, // -100..100 (lateral chromatic aberration B/Y)
    #[serde(default)]
    pub masks: Vec<MaskLayer>,
    #[serde(default)]
    pub heal_spots: Vec<HealSpot>,
    #[serde(default)]
    pub snapshots: Vec<Snapshot>,
}

impl Default for EditRecipe {
    fn default() -> Self {
        Self {
            version: 1,
            rating: 0,
            flag: FlagState::None,
            color_label: ColorLabel::None,
            tags: Vec::new(),
            copy_name: None,
            temperature: 0.0,
            tint: 0.0,
            exposure: 0.0,
            contrast: 0.0,
            highlights: 0.0,
            shadows: 0.0,
            whites: 0.0,
            blacks: 0.0,
            brilliance: 0.0,
            auto_match_enabled: true,
            auto_match_strength: 85.0,
            texture: 0.0,
            clarity: 0.0,
            dehaze: 0.0,
            vibrance: 0.0,
            saturation: 0.0,
            curves: ToneCurves::default(),
            hsl: default_hsl(),
            grading_shadows: ColorWheel::default(),
            grading_midtones: ColorWheel::default(),
            grading_highlights: ColorWheel::default(),
            grading_blending: 50.0,
            grading_balance: 0.0,
            sharpen_amount: 0.0,
            sharpen_radius: 1.0,
            sharpen_masking: 20.0,
            denoise_luma: 0.0,
            denoise_color: 0.0,
            denoise_detail: 50.0,
            ai_denoise_enabled: false,
            ai_denoise_model: default_ai_denoise_model(),
            ai_denoise_strength: 80.0,
            ai_denoise_detail: 35.0,
            bw_enabled: false,
            dynamic_contrast: 0.0,
            glow_amount: 0.0,
            glow_radius: 35.0,
            vignette_amount: 0.0,
            vignette_midpoint: 50.0,
            vignette_roundness: 0.0,
            vignette_feather: 55.0,
            grain_amount: 0.0,
            grain_size: 25.0,
            grain_roughness: 50.0,
            crop: CropTransform::default(),
            lens_distortion: 0.0,
            ca_red_cyan: 0.0,
            ca_blue_yellow: 0.0,
            masks: Vec::new(),
            heal_spots: Vec::new(),
            snapshots: Vec::new(),
        }
    }
}
