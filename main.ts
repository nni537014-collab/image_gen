import ws from 'ws';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url'; // ◄ 1. Add this native utility

dotenv.config();

// ◄ 2. Reconstruct the directory paths using modern ES module syntax
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);


const SERVER_ADDRESS = process.env.COMFYUI_SERVER || '127.0.0.1:8188';
const CLIENT_ID = crypto.randomUUID(); // Unique ID for this session

// 1. Load the API JSON workflow you exported from the ComfyUI Dev Mode
const workflowRaw = fs.readFileSync(path.join(__dirname, 'workflow.json'), 'utf8');
const workflow = JSON.parse(workflowRaw);

// Helper function to modify values in your workflow dynamically
function configurePrompt(positivePrompt: string, negativePrompt: string) {
    // Deep clone the base workflow
    const promptPayload = JSON.parse(JSON.stringify(workflow));
    
    // Find and modify your nodes. Look inside your workflow_api.json file
    // to find the exact ID numbers for your specific nodes.
    // Below are typical standard IDs:
    
    // Example: Find the Positive CLIP Text Encode node (usually ID "6" or "7")
    if (promptPayload["6"]) {
        promptPayload["6"].inputs.text = positivePrompt;
    }
    
    // Example: Find the Negative CLIP Text Encode node
    if (promptPayload["7"]) {
        promptPayload["7"].inputs.text = negativePrompt;
    }
    
    return promptPayload;
}

// 2. HTTP Helper to push the generation request
async function queuePrompt(prompt: any): Promise<string> {
    const response = await fetch(`http://${SERVER_ADDRESS}/prompt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, client_id: CLIENT_ID })
    });
    
    const data = await response.json() as { prompt_id: string };
    return data.prompt_id;
}

// 3. HTTP Helper to download the finished image
async function downloadImage(filename: string, subfolder: string, folderType: string): Promise<Buffer> {
    const url = `http://${SERVER_ADDRESS}/view?filename=${encodeURIComponent(filename)}&subfolder=${encodeURIComponent(subfolder)}&type=${folderType}`;
    const response = await fetch(url);
    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
}

// 4. Main execution loop using WebSockets for tracking progress
async function generateImage(positive: string, negative: string) {
    const socket = new ws(`ws://${SERVER_ADDRESS}/ws?clientId=${CLIENT_ID}`);
    const promptPayload = configurePrompt(positive, negative);
    let targetPromptId = '';

    socket.on('open', async () => {
        console.log('🔌 Connected to ComfyUI local server.');
        try {
            targetPromptId = await queuePrompt(promptPayload);
            console.log(`📥 Generation Queued. ID: ${targetPromptId}`);
        } catch (error) {
            console.error('Error queuing execution:', error);
            socket.close();
        }
    });

    socket.on('message', async (data: ws.RawData) => {
        try {
            const message = JSON.parse(data.toString());

            // Track real-time progress updates from KSampler
            if (message.type === 'progress' && message.data.prompt_id === targetPromptId) {
                const current = message.data.value;
                const max = message.data.max;
                const percentage = Math.round((current / max) * 100);
                console.log(`⏳ Generation progress: ${percentage}% (${current}/${max} steps)`);
            }

            // Fire when execution completes
            if (message.type === 'executed' && message.data.prompt_id === targetPromptId) {
                console.log('✅ Node execution complete!');
                
                // Extract output images metadata
                const nodeOutputs = message.data.output;
                for (const nodeId of Object.keys(nodeOutputs)) {
                    if (nodeOutputs[nodeId]) {
                        for (const img of nodeOutputs[nodeId]) {
                            console.log(`💾 Downloading output image: ${img.filename}...`);
                            const fileBuffer = await downloadImage(img.filename, img.subfolder, img.type);
                            
                            const outputPath = path.join(__dirname, `output_${Date.now()}.png`);
                            fs.writeFileSync(outputPath, fileBuffer);
                            console.log(`🎉 Image saved successfully to: ${outputPath}`);
                        }
                    } 
                    console.log(typeof nodeOutputs[nodeId])
                    console.log(`node outputes id: ${nodeId}`) 
                    console.log(nodeOutputs[nodeId])
                }
                socket.close();
            }
        } catch (e) {
            // Ignore non-JSON system notifications
        }
    });

    socket.on('close', () => {
        console.log('🔌 Connection closed.');
        process.exit(0);
    });
}

// Fire the execution
generateImage(
    "apple, fruit, plain background", 
    "blurry, low quality, distorted"
);
