#[cfg(feature = "ai-onnx")]
mod ai_e2e {
    use image::{DynamicImage, Rgb, RgbImage};
    use kehys_raw_lib::ai_mask::{run_birefnet_subject, run_mobilesam_points};
    use kehys_raw_lib::denoise::run_scunet_tiled;
    use kehys_raw_lib::models::is_model_installed;
    use kehys_raw_lib::recipe::SamPoint;
    use std::time::Instant;

    fn make_synthetic_image(w: u32, h: u32) -> DynamicImage {
        let mut img = RgbImage::new(w, h);
        for y in 0..h {
            for x in 0..w {
                let dx = (x as f32 / w as f32) - 0.5;
                let dy = (y as f32 / h as f32) - 0.5;
                let in_circle = dx * dx + dy * dy < 0.08;
                let p = if in_circle {
                    Rgb([220, 80, 60])
                } else {
                    Rgb([30, 60, 110])
                };
                img.put_pixel(x, y, p);
            }
        }
        DynamicImage::ImageRgb8(img)
    }

    #[test]
    #[ignore]
    fn e2e_scunet_multitile_and_small() {
        assert!(is_model_installed("scunet_psnr"), "scunet_psnr not installed");

        // 1) Multi-tile 1200x800 (6 tiles, non-multiple of 512)
        let (w, h) = (1200usize, 800usize);
        let mut src = vec![0.45f32; w * h * 3];
        for i in 0..(w * h) {
            let noise = ((i * 73) % 19) as f32 / 190.0 - 0.05;
            src[i * 3] = (0.5 + noise).clamp(0.0, 1.0);
            src[i * 3 + 1] = (0.4 + noise).clamp(0.0, 1.0);
            src[i * 3 + 2] = (0.6 + noise).clamp(0.0, 1.0);
        }
        let t0 = Instant::now();
        let out = run_scunet_tiled(w, h, &src, "scunet_psnr").expect("SCUNet 1200x800 failed");
        assert_eq!(out.len(), w * h * 3);
        let center = (h / 2 * w + w / 2) * 3;
        println!(
            "[E2E SCUNet 1200x800] OK in {:.2}s, center RGB=({:.3}, {:.3}, {:.3})",
            t0.elapsed().as_secs_f32(),
            out[center],
            out[center + 1],
            out[center + 2]
        );
        assert!(out[center] > 0.3 && out[center] < 0.7);

        // 2) Small image < 512px (320x240) to verify fixed 512x512 tile padding works
        let (sw, sh) = (320usize, 240usize);
        let small_src = vec![0.5f32; sw * sh * 3];
        let t1 = Instant::now();
        let small_out =
            run_scunet_tiled(sw, sh, &small_src, "scunet_psnr").expect("SCUNet 320x240 failed");
        assert_eq!(small_out.len(), sw * sh * 3);
        println!(
            "[E2E SCUNet 320x240] OK in {:.2}s, pixel0={:.3}",
            t1.elapsed().as_secs_f32(),
            small_out[0]
        );
    }

    #[test]
    #[ignore]
    fn e2e_birefnet_subject() {
        assert!(is_model_installed("birefnet_lite"), "birefnet_lite not installed");
        let img = make_synthetic_image(900, 600);
        let t0 = Instant::now();
        let mask = run_birefnet_subject(&img, false).expect("BiRefNet failed");
        assert_eq!(mask.dimensions(), (900, 600));
        let center_val = mask.get_pixel(450, 300)[0];
        let corner_val = mask.get_pixel(10, 10)[0];
        println!(
            "[E2E BiRefNet 900x600] OK in {:.2}s, center={}, corner={}",
            t0.elapsed().as_secs_f32(),
            center_val,
            corner_val
        );
    }

    #[test]
    #[ignore]
    fn e2e_mobilesam_points() {
        assert!(is_model_installed("mobilesam"), "mobilesam not installed");
        let img = make_synthetic_image(900, 600);
        let pts = vec![SamPoint {
            x: 0.5,
            y: 0.5,
            positive: true,
        }];
        let t0 = Instant::now();
        let mask = run_mobilesam_points(&img, &pts).expect("MobileSAM failed");
        assert_eq!(mask.dimensions(), (900, 600));
        let center_val = mask.get_pixel(450, 300)[0];
        let corner_val = mask.get_pixel(10, 10)[0];
        println!(
            "[E2E MobileSAM 900x600] OK in {:.2}s, center={}, corner={}",
            t0.elapsed().as_secs_f32(),
            center_val,
            corner_val
        );
        assert!(
            center_val > corner_val,
            "Expected center subject ({}) > corner background ({})",
            center_val,
            corner_val
        );
    }
}
